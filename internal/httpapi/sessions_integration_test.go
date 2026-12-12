//go:build integration

package httpapi

import (
	"encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"tireshop/internal/httpcommon"
	"tireshop/internal/requestsapi"
)

func TestOwnSessions(t *testing.T) {
	_, pool := apiPools(t)
	owner := adminDB(t)
	for _, name := range []string{"sessions-one", "sessions-two"} {
		provisionTestAdmin(t, owner, name)
	}
	const origin = "http://localhost:5173"
	api := requestsapi.Requests(pool, []string{origin})
	call := func(method, path, body string, want int, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, origin+"/api/admin/"+path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Admin-Request", "1")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "Mozilla/5.0 (Android) Chrome/110 Mobile")
		req.Header.Set("X-Forwarded-For", "192.0.2.88")
		req.RemoteAddr = "192.0.2.22:5001"
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		out := httptest.NewRecorder()
		api.ServeHTTP(out, req)
		if out.Code != want {
			t.Fatalf("%s: status %d, want %d", path, out.Code, want)
		}
		return out
	}
	login := func(user string, cookies ...*http.Cookie) (*http.Cookie, *http.Cookie, string) {
		t.Helper()
		resp := call("POST", "login", `{"username":"`+user+`","password":"synthetic-test-password"}`, 200, cookies...)
		var s httpcommon.Session
		cs := resp.Result().Cookies()
		if json.Unmarshal(resp.Body.Bytes(), &s) != nil || len(cs) != 2 || !httpcommon.ValidUUID(s.ID) || s.Remaining != 14400 || cs[0].MaxAge != 115200 || !cs[1].HttpOnly {
			t.Fatal("unexpected session metadata")
		}
		return cs[0], cs[1], s.ID
	}
	first, marker, id := login("sessions-one")
	call("POST", "notifications/read", "{}", 200, first)
	second, _, secondID := login("sessions-one", marker)
	other, _, otherID := login("sessions-two", marker)
	if strings.Contains(call("GET", "session", "", 200, second).Body.String(), `"unread":true`) {
		t.Fatal("known browser generated duplicate alert")
	}
	list := call("GET", "sessions", "", 200, first).Body.String()
	if strings.Count(list, `"device"`) != 2 || !strings.Contains(list, "Android") || !strings.Contains(list, "192.0.2.22") || strings.Contains(list, "192.0.2.88") || strings.Contains(list, otherID) || strings.Contains(list, first.Value) || strings.Contains(list, "hash") || strings.Count(list, `"current":true`) != 1 {
		t.Fatal("unexpected device list")
	}
	call("POST", "sessions/"+otherID+"/revoke", "{}", 200, first)
	call("GET", "session", "", 200, other)
	call("POST", "sessions/"+secondID+"/revoke", "{}", 200, first)
	call("POST", "session/activity", "{}", 401, second)
	third, _, _ := login("sessions-one")
	notices := call("GET", "notifications", "", 200, first).Body.String()
	if strings.Count(notices, `"device"`) != 2 || strings.Count(notices, `"unread":true`) != 1 || strings.Contains(notices, marker.Value) {
		t.Fatal("incorrect browser notices")
	}
	call("POST", "sessions/others/revoke", "{}", 200, first)
	call("GET", "session", "", 401, third)
	call("GET", "session", "", 200, other)
	age := func(start, active string) {
		t.Helper()
		_, err := owner.Exec(t.Context(), `UPDATE requests.admin_sessions SET signed_in_at=now()-$2::text::interval,last_active_at=now()-$3::text::interval WHERE session_id=$1`, id, start, active)
		if err != nil {
			t.Fatal(err)
		}
	}
	remaining := func(method, path string) int {
		t.Helper()
		var s httpcommon.Session
		if err := json.Unmarshal(call(method, path, "{}", 200, first).Body.Bytes(), &s); err != nil {
			t.Fatal(err)
		}
		return s.Remaining
	}
	age("5 hours", "3 hours")
	if n := remaining("GET", "session"); n < 3595 || n > 3600 {
		t.Fatal("passive reads refreshed idle timer")
	}
	if n := remaining("POST", "session/activity"); n < 14395 || n > 14400 {
		t.Fatal("activity did not refresh idle timer")
	}
	age("31 hours", "2 hours")
	if n := remaining("POST", "session/activity"); n < 3595 || n > 3600 {
		t.Fatal("absolute deadline extended")
	}
	age("33 hours", "1 minute")
	call("GET", "session", "", 401, first)
	age("5 hours", "4 hours")
	call("POST", "session/activity", "{}", 401, first)
	call("GET", "sessions", "", 401, first)
}
