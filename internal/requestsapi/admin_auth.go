package requestsapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/adminauth"
	"tireshop/internal/httpcommon"
)

type adminGate struct {
	pool    *pgxpool.Pool
	origins []string
}

func (a adminGate) actor(ctx context.Context, r *http.Request) (httpcommon.Session, error) {
	cookie, err := r.Cookie(httpcommon.SessionCookie)
	if err != nil || len(cookie.Value) != 64 {
		return httpcommon.Session{}, pgx.ErrNoRows
	}
	hash := sha256.Sum256([]byte(cookie.Value))
	var actor httpcommon.Session
	err = a.pool.QueryRow(ctx, `SELECT u.username,u.role FROM requests.admin_sessions s JOIN requests.admin_users u USING(username)
 WHERE token_hash=$1 AND expires_at>now() AND active`, hash[:]).Scan(&actor.Username, &actor.Role)
	return actor, err
}
func (a adminGate) protect(next func(http.ResponseWriter, *http.Request, httpcommon.Session)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()
		r = r.WithContext(ctx)
		actor, err := a.actor(ctx, r)
		if errors.Is(err, pgx.ErrNoRows) {
			httpcommon.Fail(w, 401, "unauthorized", "Войдите в админ-панель")
			return
		}
		if err != nil || !actor.Valid() {
			httpcommon.Fail(w, 503, "unavailable", "Проверка сессии временно недоступна")
			return
		}
		if r.Method != "GET" && !httpcommon.AllowedMutation(w, r, a.origins) {
			return
		}
		next(w, r, actor)
	}
}
func cookieFor(value string, age int) *http.Cookie {
	return &http.Cookie{Name: httpcommon.SessionCookie, Value: value, Path: "/api", HttpOnly: true, Secure: os.Getenv("ADMIN_LOCAL_HTTP") != "1", SameSite: http.SameSiteStrictMode, MaxAge: age}
}

// Login has both a fixed-window peer/account budget and a memory-work cap.
// Counters are process-local; a production proxy needs a shared policy.
type loginWindow struct {
	since time.Time
	count int
}

func newAttemptLimit() func(string, string) bool {
	var mu sync.Mutex
	windows := map[string]loginWindow{}
	return func(peer, username string) bool {
		// Socket peer only; do not trust forwarded headers.
		if i := strings.LastIndex(peer, ":"); i >= 0 {
			peer = peer[:i]
		}
		mu.Lock()
		now := time.Now()
		for key, v := range windows {
			if now.Sub(v.since) >= time.Minute {
				delete(windows, key)
			}
		}
		allowed := len(windows) < 2046
		if allowed {
			for _, key := range []string{"ip:" + peer, "user:" + username} {
				v := windows[key]
				if v.count == 0 {
					v.since = now
				}
				v.count++
				windows[key] = v
				allowed = allowed && v.count <= 5
			}
		}
		mu.Unlock()

		return allowed
	}
}

func (a adminGate) routes(mux *http.ServeMux) {
	work := make(chan struct{}, 2)
	allowLogin := newAttemptLimit()
	a.accountRoutes(mux, work, newAttemptLimit())
	dummy := adminauth.Hash("unused-account-timing-placeholder")
	mux.HandleFunc("POST /api/admin/login", func(w http.ResponseWriter, r *http.Request) {
		if !httpcommon.AllowedMutation(w, r, a.origins) {
			return
		}
		var in struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if !httpcommon.AdminBody(w, r, &in) {
			return
		}
		in.Username = strings.ToLower(strings.TrimSpace(in.Username))
		if len(in.Username) > 80 || len(in.Password) > 1024 {
			httpcommon.Fail(w, 401, "invalid_login", "Неверный логин или пароль")
			return
		}
		if !allowLogin(r.RemoteAddr, in.Username) {
			w.Header().Set("Retry-After", "60")
			httpcommon.Fail(w, 429, "rate_limited", "Слишком много попыток. Подождите минуту")
			return
		}
		select {
		case work <- struct{}{}:
			defer func() { <-work }()
		default:
			httpcommon.Fail(w, 429, "rate_limited", "Вход занят. Повторите позже")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		// Lock the account through session creation so a concurrent password reset
		// cannot leave a fresh session authenticated with the previous password.
		tx, err := a.pool.Begin(ctx)
		if err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Вход временно недоступен")
			return
		}
		defer tx.Rollback(ctx)
		if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))`, "admin:"+in.Username); err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Вход временно недоступен")
			return
		}
		var hash, role string
		err = tx.QueryRow(ctx, `SELECT password_hash,role FROM requests.admin_users WHERE username=$1 AND active`, in.Username).Scan(&hash, &role)
		missing := errors.Is(err, pgx.ErrNoRows)
		if err != nil && !missing {
			httpcommon.Fail(w, 503, "unavailable", "Вход временно недоступен")
			return
		}
		if missing {
			hash = dummy
		}
		if !adminauth.Verify(hash, in.Password) || missing {
			httpcommon.Fail(w, 401, "invalid_login", "Неверный логин или пароль")
			return
		}
		raw := make([]byte, 32)
		if _, err = rand.Read(raw); err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Вход временно недоступен")
			return
		}
		token := hex.EncodeToString(raw)
		digest := sha256.Sum256([]byte(token))
		_, err = tx.Exec(ctx, `DELETE FROM requests.admin_sessions WHERE expires_at<=now()`)
		if err == nil {
			_, err = tx.Exec(ctx, `INSERT INTO requests.admin_sessions(token_hash,username,expires_at) VALUES($1,$2,now()+interval '72 hours')`, digest[:], in.Username)
		}
		if err != nil || tx.Commit(ctx) != nil {
			httpcommon.Fail(w, 503, "unavailable", "Вход временно недоступен")
			return
		}
		http.SetCookie(w, cookieFor(token, 72*60*60))
		httpcommon.WriteJSON(w, 200, httpcommon.Session{Username: in.Username, Role: role})
	})
	mux.HandleFunc("GET /api/admin/session", a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		// Older catalog and exchange builds trust any 200 and do not send
		// this header on introspection. Never grant them a staff session.
		if actor.Role != "admin" && r.Header.Get("X-Admin-Request") != "1" {
			httpcommon.Forbidden(w)
			return
		}
		httpcommon.WriteJSON(w, 200, actor)
	}))
	mux.HandleFunc("POST /api/admin/logout", a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		cookie, _ := r.Cookie(httpcommon.SessionCookie)
		digest := sha256.Sum256([]byte(cookie.Value))
		if _, err := a.pool.Exec(r.Context(), `DELETE FROM requests.admin_sessions WHERE token_hash=$1`, digest[:]); err != nil {
			httpcommon.Fail(w, 503, "unavailable", "Выход не подтверждён")
			return
		}
		http.SetCookie(w, cookieFor("", -1))
		httpcommon.WriteJSON(w, 200, map[string]bool{"ok": true})
	}))
}
