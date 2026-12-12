package requestsapi

import (
	"crypto/sha256"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"tireshop/internal/adminauth"
	"tireshop/internal/httpcommon"
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9_.-]{1,80}$`)

type account struct {
	Username   string     `json:"username"`
	Role       string     `json:"role"`
	Active     bool       `json:"active"`
	Version    int64      `json:"version"`
	DisabledAt *time.Time `json:"disabled_at,omitempty"`
	DisabledBy *string    `json:"disabled_by,omitempty"`
}

func (a adminGate) accountRoutes(mux *http.ServeMux, work chan struct{}, allowAttempt func(string, string) bool) {
	mux.HandleFunc("GET /api/admin/users", a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
		if actor.Role != "admin" {
			httpcommon.Forbidden(w)
			return
		}
		rows, err := a.pool.Query(r.Context(), `SELECT username,role,active,version,disabled_at,disabled_by
			FROM requests.admin_users ORDER BY active DESC, username`)
		if err != nil {
			accountUnavailable(w)
			return
		}
		users, err := pgx.CollectRows(rows, pgx.RowToStructByPos[account])
		if err != nil {
			accountUnavailable(w)
			return
		}
		httpcommon.WriteJSON(w, 200, users)
	}))

	change := func(operation string) http.HandlerFunc {
		return a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
			self := operation == "password"
			if !self && actor.Role != "admin" {
				httpcommon.Forbidden(w)
				return
			}
			var in struct {
				Username string  `json:"username"`
				Role     string  `json:"role"`
				Version  int64   `json:"version"`
				Password *string `json:"password"`
				Current  string  `json:"current_password"`
			}
			if !httpcommon.AdminBody(w, r, &in) {
				return
			}
			name := strings.ToLower(strings.TrimSpace(in.Username))
			if self {
				name = actor.Username
			}
			if !usernamePattern.MatchString(name) {
				httpcommon.Fail(w, 422, "invalid_name", "Логин должен содержать от 1 до 80 латинских букв, цифр или знаков . _ -")
				return
			}
			if (operation == "create" || operation == "edit") && in.Role != "viewer" && in.Role != "operator" {
				httpcommon.Forbidden(w)
				return
			}
			if (self || operation == "create") && in.Password == nil || in.Password != nil && !adminauth.ValidPassword(*in.Password) {
				httpcommon.Fail(w, 422, "invalid_password", "Используйте не менее 12 символов, максимум 1024 байта")
				return
			}
			var previous, hash *string
			if in.Password != nil {
				select {
				case work <- struct{}{}:
					defer func() { <-work }()
				default:
					httpcommon.Fail(w, 429, "busy", "Повторите немного позже")
					return
				}
				if self {
					if !allowAttempt(r.RemoteAddr, actor.Username) {
						httpcommon.Fail(w, 429, "rate_limited", "Слишком много попыток. Подождите минуту")
						return
					}
					var old string
					if err := a.pool.QueryRow(r.Context(), "SELECT password_hash FROM requests.admin_users WHERE username=$1 AND active", name).Scan(&old); err != nil {
						accountUnavailable(w)
						return
					}
					if len(in.Current) > 1024 || !adminauth.Verify(old, in.Current) {
						httpcommon.Fail(w, 422, "wrong_password", "Текущий пароль неверный")
						return
					}
					previous = &old
				}
				value := adminauth.Hash(*in.Password)
				hash = &value
			}
			cookie, _ := r.Cookie(httpcommon.SessionCookie)
			digest := sha256.Sum256([]byte(cookie.Value))
			var result string
			err := a.pool.QueryRow(r.Context(), `SELECT requests.change_account($1,$2,$3,$4,$5,$6,$7)`,
				digest[:], operation, name, in.Role, hash, in.Version, previous).Scan(&result)
			if err != nil {
				accountUnavailable(w)
				return
			}
			switch result {
			case "saved", "restored":
				if self {
					http.SetCookie(w, cookieFor("", -1))
				}
				httpcommon.WriteJSON(w, 200, map[string]bool{"restored": result == "restored"})
			case "expired":
				httpcommon.Fail(w, 401, "unauthorized", "Войдите заново")
			case "exists":
				httpcommon.Fail(w, 409, "exists", "Этот логин уже занят")
			case "stale":
				httpcommon.Fail(w, 409, "stale", "Учётная запись изменилась. Откройте список заново")
			default:
				httpcommon.Forbidden(w)
			}
		})
	}
	mux.HandleFunc("POST /api/admin/password", change("password"))
	mux.HandleFunc("POST /api/admin/users", change("create"))
	mux.HandleFunc("PUT /api/admin/users", change("edit"))
	mux.HandleFunc("POST /api/admin/users/disable", change("disable"))
}

func accountUnavailable(w http.ResponseWriter) {
	httpcommon.Fail(w, 503, "unavailable", "Не удалось проверить данные пользователя. Обновите список")
}
