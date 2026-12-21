package requestsapi

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"tireshop/internal/httpcommon"
	"tireshop/internal/requests/postgres"
)

var releaseVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
var releaseRevision = regexp.MustCompile(`^[a-f0-9]{40}$`)

func releaseHandler(store *postgres.Store) http.HandlerFunc {
	digest, err := hex.DecodeString(os.Getenv("RELEASE_TOKEN_SHA256"))
	return func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		sum := sha256.Sum256([]byte(token))
		if err != nil || !ok || len(token) != 64 || subtle.ConstantTimeCompare(digest, sum[:]) != 1 {
			httpcommon.Forbidden(w)
			return
		}
		var event struct {
			Version  string `json:"version"`
			Revision string `json:"revision"`
		}
		if !httpcommon.AdminBody(w, r, &event) {
			return
		}
		if len(event.Version) > 64 || !releaseVersion.MatchString(event.Version) || !releaseRevision.MatchString(event.Revision) {
			httpcommon.Fail(w, 400, "invalid_release", "Проверьте номер и ревизию выпуска")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		if err := store.NotifyRelease(ctx, event.Version, event.Revision); errors.Is(err, postgres.ErrReleaseConflict) {
			httpcommon.Fail(w, 409, "release_conflict", "У этой версии уже есть другая ревизия")
		} else if err != nil {
			accountUnavailable(w)
		} else {
			httpcommon.WriteJSON(w, 200, map[string]bool{"ok": true})
		}
	}
}

type notice struct {
	ID      string    `json:"id"`
	Kind    string    `json:"kind"`
	Subject string    `json:"subject,omitempty"`
	Created time.Time `json:"created_at"`
	Unread  bool      `json:"unread"`
	Device  string    `json:"device,omitempty"`
	IP      string    `json:"ip,omitempty"`
}

func (a adminGate) inboxRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/notifications/inbox", a.protect(func(w http.ResponseWriter, r *http.Request, s httpcommon.Session) {
		before := r.URL.Query().Get("before")
		if before != "" && !httpcommon.ValidUUID(before) {
			httpcommon.Fail(w, 400, "invalid_cursor", "Проверьте указатель страницы")
			return
		}
		const size = 50
		rows, err := a.pool.Query(r.Context(), `SELECT id::text,kind,subject,created_at,read_at IS NULL,device,ip
          FROM requests.web_notifications n WHERE username=$1
          AND ($2::text='' OR (n.created_at,n.id) < (
            SELECT created_at,id FROM requests.web_notifications WHERE username=$1 AND id=nullif($2,'')::uuid
          )) ORDER BY n.created_at DESC,n.id DESC LIMIT $3`, s.Username, before, size+1)
		if err != nil {
			accountUnavailable(w)
			return
		}
		items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (notice, error) {
			var item notice
			err := row.Scan(&item.ID, &item.Kind, &item.Subject, &item.Created, &item.Unread, &item.Device, &item.IP)
			return item, err
		})
		if err != nil {
			accountUnavailable(w)
			return
		}
		httpcommon.WriteJSON(w, 200, struct {
			Items  []notice `json:"items"`
			More   bool     `json:"has_more"`
			Unread bool     `json:"unread"`
		}{items[:min(size, len(items))], len(items) > size, s.Unread})
	}))
	mux.HandleFunc("POST /api/admin/notifications/inbox/read", a.protect(func(w http.ResponseWriter, r *http.Request, s httpcommon.Session) {
		var input struct {
			ID  string `json:"id"`
			All bool   `json:"all"`
		}
		if !httpcommon.AdminBody(w, r, &input) {
			return
		}
		if input.All && input.ID != "" || !input.All && !httpcommon.ValidUUID(input.ID) {
			httpcommon.Fail(w, 400, "invalid_notice", "Выберите уведомление или отметьте все")
			return
		}
		_, err := a.pool.Exec(r.Context(), `WITH visible AS (
          SELECT id,kind FROM requests.web_notifications WHERE username=$1 AND read_at IS NULL
          AND ($2::text='' OR id=nullif($2,'')::uuid)
        ), logins AS (
          UPDATE requests.login_notices SET read_at=now() WHERE username=$1 AND read_at IS NULL
          AND notice_id IN (SELECT id FROM visible WHERE kind='login')
        )
        UPDATE requests.notification_deliveries SET read_at=now()
        WHERE username=$1 AND channel='web' AND read_at IS NULL
          AND event_id IN (SELECT id FROM visible WHERE kind<>'login')`, s.Username, input.ID)
		if err != nil {
			accountUnavailable(w)
			return
		}
		httpcommon.WriteJSON(w, 200, map[string]bool{"ok": true})
	}))
}
