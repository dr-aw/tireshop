package requestsapi

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"tireshop/internal/httpcommon"
)

// This cookie only recognises a browser for login notices. It cannot authenticate.
const browserCookie = "tireshop_browser"

var securityLog = slog.New(slog.NewJSONHandler(os.Stdout, nil))

func browserMarker(r *http.Request) string {
	if c, err := r.Cookie(browserCookie); err == nil && len(c.Value) == 64 {
		if _, err := hex.DecodeString(c.Value); err == nil {
			return c.Value
		}
	}
	var id [32]byte
	rand.Read(id[:])
	return hex.EncodeToString(id[:])
}

// No raw User-Agent or untrusted forwarding headers in the database.
func loginDevice(r *http.Request) (string, *string) {
	ua := strings.ToLower(r.UserAgent())
	has := func(s string) bool { return strings.Contains(ua, s) }
	osName := "Неизвестная ОС"
	switch {
	case has("ipad"):
		osName = "iPadOS"
	case has("iphone"):
		osName = "iOS"
	case has("android"):
		osName = "Android"
	case has("windows"):
		osName = "Windows"
	case has("cros"):
		osName = "ChromeOS"
	case has("macintosh"):
		osName = "macOS"
	case has("linux"):
		osName = "Linux"
	}
	browser := "Браузер неизвестен"
	switch {
	case has("edg/") || has("edga/") || has("edgios/"):
		browser = "Edge"
	case has("yabrowser/"):
		browser = "Яндекс Браузер"
	case has("opr/"):
		browser = "Opera"
	case has("firefox/") || has("fxios/"):
		browser = "Firefox"
	case has("chrome/") || has("crios/"):
		browser = "Chrome"
	case has("safari/"):
		browser = "Safari"
	}
	device := "Устройство"
	switch {
	case has("ipad") || has("tablet") || has("android") && !has("mobile"):
		device = "Планшет"
	case has("mobile") || has("iphone"):
		device = "Телефон"
	case osName != "Неизвестная ОС":
		device = "Компьютер"
	}
	label := device + " · " + osName + " · " + browser
	if addr, err := netip.ParseAddrPort(r.RemoteAddr); err == nil {
		ip := addr.Addr().Unmap().String()
		return label, &ip
	}
	return label, nil
}

func createSession(r *http.Request, tx pgx.Tx, username string, digest [32]byte, marker string) (httpcommon.Session, error) {
	ctx := r.Context()
	var actor httpcommon.Session
	device, ip := loginDevice(r)
	hash := sha256.Sum256([]byte(marker))
	if _, err := tx.Exec(ctx, "DELETE FROM requests.admin_sessions WHERE expires_at<=now()"); err != nil {
		return actor, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM requests.login_notices WHERE created_at <= now()-interval '90 days'"); err != nil {
		return actor, err
	}
	_, err := tx.Exec(ctx, `INSERT INTO requests.login_notices(username,browser_hash,device,peer_ip)
 VALUES($1,$2,$3,$4) ON CONFLICT (username,browser_hash) DO NOTHING`, username, hash[:], device, ip)
	if err != nil {
		return actor, err
	}
	actor.Username = username
	err = tx.QueryRow(ctx, `INSERT INTO requests.admin_sessions(token_hash,username,expires_at,device,peer_ip)
 VALUES($1,$2,now()+interval '32 hours',$3,$4)
 RETURNING session_id::text,extract(epoch FROM expires_at-now())::int,
 EXISTS(SELECT 1 FROM requests.web_notifications WHERE username=$2 AND read_at IS NULL)`, digest[:], username, device, ip).Scan(&actor.ID, &actor.Remaining, &actor.Unread)
	return actor, err
}

type sessionEntry struct {
	ID      string    `json:"id"`
	Device  string    `json:"device"`
	IP      string    `json:"ip"`
	Created time.Time `json:"created_at"`
	Active  time.Time `json:"last_active_at,omitzero"`
	Expires time.Time `json:"expires_at,omitzero"`
	Current bool      `json:"current,omitempty"`
	Unread  bool      `json:"unread,omitempty"`
}

func (a adminGate) sessionRoutes(mux *http.ServeMux) {
	route := func(pattern string, handler func(*http.Request, httpcommon.Session) (any, error)) {
		mux.HandleFunc(pattern, a.protect(func(w http.ResponseWriter, r *http.Request, actor httpcommon.Session) {
			result, err := handler(r, actor)
			if errors.Is(err, pgx.ErrNoRows) {
				httpcommon.Fail(w, 401, "unauthorized", "Сеанс завершён")
				return
			}
			if err != nil {
				accountUnavailable(w)
				return
			}
			httpcommon.WriteJSON(w, 200, result)
		}))
	}
	route("POST /api/admin/session/activity", func(r *http.Request, s httpcommon.Session) (any, error) {
		// Both checks happen in the UPDATE, so expired or revoked sessions cannot be revived.
		err := a.pool.QueryRow(r.Context(), `UPDATE requests.admin_sessions
    SET last_active_at=clock_timestamp()
    WHERE session_id=$1 AND expires_at>clock_timestamp()
    RETURNING extract(epoch FROM expires_at-clock_timestamp())::int`, s.ID).Scan(&s.Remaining)
		return s, err
	})
	route("GET /api/admin/sessions", func(r *http.Request, s httpcommon.Session) (any, error) {
		rows, err := a.pool.Query(r.Context(), `SELECT session_id::text,device,coalesce(host(peer_ip),''),signed_in_at,last_active_at,expires_at,session_id=$2 AS current_session
  FROM requests.admin_sessions WHERE username=$1 AND expires_at>now()
  ORDER BY current_session DESC,last_active_at DESC`, s.Username, s.ID)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, func(row pgx.CollectableRow) (sessionEntry, error) {
			var item sessionEntry
			err := row.Scan(&item.ID, &item.Device, &item.IP, &item.Created, &item.Active, &item.Expires, &item.Current)
			return item, err
		})
	})
	route("POST /api/admin/sessions/{id}/revoke", func(r *http.Request, s httpcommon.Session) (any, error) {
		target := r.PathValue("id")
		// The current session is terminated via logout only.
		_, err := a.pool.Exec(r.Context(), `DELETE FROM requests.admin_sessions WHERE username=$1 AND session_id<>$2 AND ($3='others' OR session_id::text=$3)`, s.Username, s.ID, target)
		return map[string]bool{"ok": true}, err
	})
	route("GET /api/admin/notifications", func(r *http.Request, s httpcommon.Session) (any, error) {
		rows, err := a.pool.Query(r.Context(), `SELECT notice_id::text,device,coalesce(host(peer_ip),''),created_at,read_at IS NULL
  FROM requests.login_notices WHERE username=$1 AND created_at>now()-interval '90 days' ORDER BY created_at DESC`, s.Username)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, func(row pgx.CollectableRow) (sessionEntry, error) {
			var item sessionEntry
			err := row.Scan(&item.ID, &item.Device, &item.IP, &item.Created, &item.Unread)
			return item, err
		})
	})
	route("POST /api/admin/notifications/read", func(r *http.Request, s httpcommon.Session) (any, error) {
		_, err := a.pool.Exec(r.Context(), "UPDATE requests.login_notices SET read_at=now() WHERE username=$1 AND read_at IS NULL", s.Username)
		return map[string]bool{"ok": true}, err
	})
}
