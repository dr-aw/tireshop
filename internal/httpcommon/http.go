package httpcommon

import (
	"context"
	"encoding/json/v2"
	"io"
	"mime"
	"net/http"
	"os"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// WriteJSON marshals before sending headers so serialization cannot leave an
// apparently successful response containing a partial JSON document.
func WriteJSON(w http.ResponseWriter, status int, value any) {
	body, err := json.Marshal(value)
	if err != nil {
		http.Error(w, "Response encoding failed", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

func Fail(w http.ResponseWriter, status int, code, message string) {
	WriteJSON(w, status, struct {
		Error Error `json:"error"`
	}{Error{code, message}})
}

// Health is process liveness; readiness additionally checks the service's own
// restricted connection. Neither endpoint exposes connection settings.
func Health(mux *http.ServeMux, pool *pgxpool.Pool, gatewayPath string) {
	live := func(w http.ResponseWriter, r *http.Request) {
		WriteJSON(w, 200, map[string]string{"status": "ok"})
	}
	ready := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		if pool.Ping(ctx) != nil {
			Fail(w, 503, "unavailable", "Сервис временно недоступен")
			return
		}
		WriteJSON(w, 200, map[string]string{"status": "ready"})
	}
	// Cloud Run reserves some paths ending in z. Keep aliases for local clients.
	mux.HandleFunc("GET /health", live)
	mux.HandleFunc("GET /ready", ready)
	mux.HandleFunc("GET "+gatewayPath, ready)
	mux.HandleFunc("GET /healthz", live)
	mux.HandleFunc("GET /readyz", ready)
}

var revisionName = regexp.MustCompile(`^[a-z][a-z0-9.-]{0,62}$`)

// Revision reports the Cloud Run revision handling the current request.
func Revision(mux *http.ServeMux, path string) {
	revision := os.Getenv("K_REVISION")
	mux.HandleFunc("GET "+path, func(w http.ResponseWriter, r *http.Request) {
		if !revisionName.MatchString(revision) {
			Fail(w, http.StatusServiceUnavailable, "revision_unavailable", "Ревизия недоступна")
			return
		}
		WriteJSON(w, http.StatusOK, map[string]string{"revision": revision})
	})
}

func Secure(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

const SessionCookie = "tireshop_admin"

var uuid = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func ValidUUID(value string) bool { return uuid.MatchString(value) }

func AdminBody(w http.ResponseWriter, r *http.Request, v any) bool {
	return AdminJSONBody(w, r, v, 64<<10)
}

func AdminJSONBody(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		Fail(w, 415, "json_required", "Ожидается JSON")
		return false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		Fail(w, 413, "body_limit", "Слишком большой запрос")
		return false
	}
	if json.Unmarshal(body, v, json.RejectUnknownMembers(true)) != nil {
		Fail(w, 400, "invalid_json", "Проверьте формат данных")
		return false
	}
	return true
}
func AllowedMutation(w http.ResponseWriter, r *http.Request, origins []string) bool {
	for _, origin := range origins {
		if origin != "" && r.Header.Get("Origin") == origin && r.Header.Get("X-Admin-Request") == "1" {
			return true
		}
	}
	Fail(w, 403, "csrf", "Источник запроса не разрешён")
	return false
}

type Session struct {
	ID        string `json:"session_id"`
	Remaining int    `json:"remaining_seconds"`
	Unread    bool   `json:"unread"`
	Username  string `json:"username"`
	Role      string `json:"role"`
}

func (s Session) Valid() bool {
	return s.Username != "" && (s.Role == "admin" || s.Role == "operator" || s.Role == "viewer")
}

func Forbidden(w http.ResponseWriter) {
	Fail(w, http.StatusForbidden, "forbidden", "Недостаточно прав для этого действия")
}
