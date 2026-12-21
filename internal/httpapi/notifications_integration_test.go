//go:build integration

package httpapi

import (
	"encoding/json/v2"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"tireshop/internal/requests/postgres"
	"tireshop/internal/requestsapi"
)

func TestStaffNotifications(t *testing.T) {
	catalog, pool := apiPools(t)
	db := adminDB(t)
	const origin = "http://localhost:5173"
	const inbox = "/api/admin/notifications/inbox"
	const release = "/internal/notifications/release"
	api := requestsapi.Requests(pool, []string{origin})
	call := func(cookie *http.Cookie, path, body, auth string, status int) *httptest.ResponseRecorder {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Admin-Request", "1")
		if auth != "" {
			req.Header.Set("Authorization", "Bearer "+auth)
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		out := httptest.NewRecorder()
		api.ServeHTTP(out, req)
		if out.Code != status {
			t.Fatalf("%s: got %d, want %d", path, out.Code, status)
		}
		return out
	}
	role := func(name, role string) {
		t.Helper()
		if _, err := db.Exec(t.Context(), "UPDATE requests.admin_users SET role=$2 WHERE username=$1", name, role); err != nil {
			t.Fatal(err)
		}
	}
	login := func(name, r string) *http.Cookie {
		provisionTestAdmin(t, db, name)
		role(name, r)
		out := call(nil, "/api/admin/login", `{"username":"`+name+`","password":"synthetic-test-password"}`, "", 200)
		cookie := out.Result().Cookies()[0]
		call(cookie, inbox+"/read", `{"all":true}`, "", 200)
		return cookie
	}
	admin := login("notice-admin", "admin")
	operator := login("notice-operator", "operator")
	viewer := login("notice-viewer", "viewer")
	call(nil, inbox, "", "", 401)
	call(operator, inbox+"/read", "{}", "", 400)
	call(operator, inbox+"?before=bad", "", "", 400)
	if _, err := db.Exec(t.Context(), `INSERT INTO requests.notification_subscriptions VALUES
        ('notice-admin','request','email'), ('notice-admin','request','telegram'),
        ('notice-viewer','request','email'), ('notice-operator','release','telegram')`); err != nil {
		t.Fatal(err)
	}
	request := newTestRequest(t, pool, []string{newTestProduct(t, catalog, 3)}, 1)
	pending := func(subject, want string) {
		t.Helper()
		var got string
		if err := db.QueryRow(t.Context(), `SELECT coalesce(string_agg(username || '/' || channel, ',' ORDER BY channel),'')
          FROM requests.notification_deliveries d JOIN requests.notification_events e ON d.event_id=e.id
          WHERE e.subject=$1 AND d.delivered_at IS NULL AND d.read_at IS NULL`, subject).Scan(&got); err != nil || got != want {
			t.Fatalf("unexpected pending deliveries %q, error %v", got, err)
		}
	}
	list := func(cookie *http.Cookie) string { return call(cookie, inbox, "", "", 200).Body.String() }
	unread := func(cookie *http.Cookie) bool {
		return strings.Contains(call(cookie, "/api/admin/session", "", "", 200).Body.String(), `"unread":true`)
	}
	if !unread(operator) || !unread(admin) || unread(viewer) || strings.Contains(list(viewer), request) {
		t.Fatal("wrong recipients")
	}
	var page struct {
		Items []struct{ ID, Subject string } `json:"items"`
	}
	body := list(operator)
	if err := json.Unmarshal([]byte(body), &page, json.MatchCaseInsensitiveNames(true)); err != nil || len(page.Items) != 2 || page.Items[0].Subject != request || strings.Contains(body, "synthetic buyer") || strings.Contains(body, "+7900") {
		t.Fatal("unexpected request notification")
	}
	cursor := page.Items[0].ID
	if older := call(operator, inbox+"?before="+cursor, "", "", 200).Body.String(); strings.Contains(older, request) || !strings.Contains(older, `"login"`) {
		t.Fatal("wrong cursor")
	}
	call(admin, inbox+"/read", `{"id":"`+cursor+`"}`, "", 200)
	if unread(admin) || !unread(operator) {
		t.Fatal("read state must be personal")
	}
	pending(request, "notice-admin/email,notice-admin/telegram")
	role("notice-operator", "viewer")
	if unread(operator) || strings.Contains(list(operator), request) {
		t.Fatal("revoked access still visible")
	}

	payload := `{"version":"1.2.0","revision":"` + strings.Repeat("b", 40) + `"}`
	call(admin, release, payload, "", 403)
	call(nil, release, payload, strings.Repeat("c", 64), 403)
	store := postgres.New(pool)
	publish := func() {
		t.Helper()
		if err := store.NotifyRelease(t.Context(), "1.2.0", strings.Repeat("b", 40)); err != nil {
			t.Fatal(err)
		}
	}
	publish()
	later := login("notice-later", "operator")
	publish()
	if err := store.NotifyRelease(t.Context(), "1.2.0", strings.Repeat("c", 40)); !errors.Is(err, postgres.ErrReleaseConflict) {
		t.Fatal("conflicting release revision accepted")
	}
	for _, cookie := range []*http.Cookie{admin, operator, viewer} {
		if !unread(cookie) || strings.Count(list(cookie), `"subject":"1.2.0"`) != 1 {
			t.Fatal("wrong release fanout")
		}
	}
	pending("1.2.0", "notice-operator/telegram")
	if unread(later) || strings.Contains(list(later), "1.2.0") {
		t.Fatal("replay added recipients")
	}
	call(viewer, inbox+"/read", `{"all":true}`, "", 200)
	if unread(viewer) || !unread(admin) {
		t.Fatal("read all crossed users")
	}
}
