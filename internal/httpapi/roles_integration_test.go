//go:build integration

package httpapi

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tireshop/internal/exchangeapi"
	"tireshop/internal/requestsapi"
)

func TestStaffRoles(t *testing.T) {
	catalog, requests := apiPools(t)
	owner := adminDB(t)
	provisionTestAdmin(t, owner, "roles-admin")
	provisionTestAdmin(t, owner, "roles-other-admin")
	const origin = "http://localhost:5173"
	token := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(token, []byte("synthetic-integration-token-for-exchange"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("EXCHANGE_TOKEN_FILE", token)
	t.Setenv("APP_ORIGINS", origin)
	rs := httptest.NewServer(requestsapi.Requests(requests, []string{origin}))
	defer rs.Close()
	t.Setenv("ADMIN_SESSION_URL", rs.URL+"/api/admin/session")
	cs := httptest.NewServer(Catalog(catalog))
	defer cs.Close()
	t.Setenv("EXCHANGE_CATALOG_URL", cs.URL)
	handler, err := exchangeapi.Exchange(t.Context(), exchangeTestPool(t), []string{origin})
	if err != nil {
		t.Fatal(err)
	}
	xs := httptest.NewServer(handler)
	defer xs.Close()
	var cookie *http.Cookie
	call := func(method, path, body string, status int) string {
		t.Helper()
		base := rs.URL
		switch strings.Split(path, "/")[0] {
		case "products", "materials":
			base = cs.URL
		case "exchange":
			base = xs.URL
		}
		req, err := http.NewRequestWithContext(t.Context(), method, base+"/api/admin/"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Origin", origin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Admin-Request", "1")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != status {
			t.Fatalf("%s %s: got %d want %d: %v", method, path, resp.StatusCode, status, err)
		}
		if path == "login" && status == 200 {
			cookie = resp.Cookies()[0]
		}
		return string(out)
	}
	call("POST", "login", `{"username":"roles-admin","password":"synthetic-test-password"}`, 200)
	admin := cookie
	call("POST", "users", `{"username":"staff","role":"admin","password":"abcdefghijkl"}`, 403)
	call("POST", "users", `{"username":"staff","role":"operator","password":"aaaaaaaaaaa"}`, 422)
	call("PUT", "users", `{"username":"roles-other-admin","role":"viewer","password":"abcdefghijkl","version":1}`, 403)
	call("POST", "users/disable", `{"username":"roles-other-admin","version":1}`, 403)
	call("POST", "users/disable", `{"username":"roles-admin","version":1}`, 403)
	const create = `{"username":"Staff","role":"operator","password":"abcdefghijkl"}`
	call("POST", "users", create, 200)
	call("POST", "users", create, 409)
	call("POST", "login", `{"username":"staff","password":"abcdefghijkl"}`, 200)
	operator := cookie
	legacy, err := http.NewRequestWithContext(t.Context(), "GET", rs.URL+"/api/admin/session", nil)
	if err != nil {
		t.Fatal(err)
	}
	legacy.AddCookie(operator)
	response, err := http.DefaultClient.Do(legacy)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 403 {
		t.Fatal("legacy client trusted staff session")
	}
	call("GET", "session", "", 200)
	call("GET", "users", "", 403)
	call("POST", "users", create, 403)
	call("POST", "products", "{}", 403)
	call("POST", "products/invalid/photos", "{}", 403)
	call("GET", "products", "", 200)
	call("POST", "materials", `{"slug":"staff-post","title":"Test","action":"draft","body":"Example"}`, 200)
	call("PUT", "materials/staff-post", `{"version":1,"action":"publish","title":"Test"}`, 403)
	call("POST", "materials", `{"slug":"about","action":"draft"}`, 403)
	call("POST", "materials", `{"slug":"staff-post","action":"withdraw"}`, 403)
	call("POST", "exchange/imports", "{}", 403)
	call("GET", "exchange/imports", "", 403)
	call("POST", "exchange/exports", "{}", 201)
	order := "requests/" + newTestRequest(t, requests, []string{newTestProduct(t, catalog, 10)}, 1)
	product := newTestProduct(t, catalog, 1)
	sale := `{"key":"00000000-0000-4000-8000-000000000081","channel":"direct","items":[{"product_id":"` + product + `","quantity":1,"unit_price_rub":125}]}`
	call("POST", "requests", sale, 201)
	call("POST", "requests", sale, 201)
	call("POST", "requests", strings.Replace(sale, "direct", "site", 1), 422)
	call("GET", "requests?channel=unknown", "", 400)
	call("POST", "requests", strings.Replace(sale, "direct", "marketplace", 1), 422)
	for _, channel := range []string{"direct", "drom", "avito", "other"} {
		call("GET", "requests?channel="+channel, "", 200)
	}
	if !strings.Contains(call("GET", "requests?channel=direct", "", 200), `"seller":"staff"`) {
		t.Fatal("missing operator sale")
	}
	call("PUT", order, `{"version":1,"status":"created","comment":"Staff"}`, 200)
	cookie = admin
	call("PUT", "users", `{"username":"staff","version":1,"role":"admin"}`, 403)
	call("PUT", "users", `{"username":"staff","version":1,"role":"viewer","password":"111111111111"}`, 200)
	call("POST", "users/disable", `{"username":"staff","version":1}`, 409)
	cookie = operator
	call("GET", "session", "", 401)
	call("POST", "login", `{"username":"staff","password":"abcdefghijkl"}`, 401)
	call("POST", "login", `{"username":"staff","password":"111111111111"}`, 200)
	viewer := cookie
	call("GET", order, "", 200)
	call("PUT", order, "{}", 403)
	call("POST", "requests", sale, 403)
	call("GET", "products", "", 200)
	call("POST", "products", "{}", 403)
	call("GET", "materials", "", 200)
	call("POST", "materials", "{}", 403)
	call("POST", "exchange/exports", "{}", 403)
	call("GET", "users", "", 403)
	cookie = admin
	call("POST", "users/disable", `{"username":"staff","version":2}`, 200)
	users := call("GET", "users", "", 200)
	if !strings.Contains(users, `"disabled_by":"roles-admin"`) || !strings.Contains(users, `"disabled_at":"`) || strings.Contains(users, "password") {
		t.Fatal("invalid user list")
	}
	cookie = viewer
	call("GET", "session", "", 401)
	cookie = admin
	if !strings.Contains(call("POST", "users", create, 200), `"restored":true`) {
		t.Fatal("missing restoration warning")
	}
	call("POST", "password", `{"current_password":"wrong","password":"abcdefghijkl"}`, 422)
	call("POST", "password", `{"current_password":"synthetic-test-password","password":"abcdefghijkl"}`, 200)
	call("GET", "session", "", 401)
	call("POST", "login", `{"username":"roles-admin","password":"abcdefghijkl"}`, 200)
}
