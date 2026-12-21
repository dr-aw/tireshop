package httpapi_test

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tireshop/internal/exchangeapi"
	"tireshop/internal/httpapi"
	"tireshop/internal/requestsapi"
)

func TestServiceRevisionRoutes(t *testing.T) {
	tokenFile := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tokenFile, []byte("synthetic-exchange-token"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("EXCHANGE_TOKEN_FILE", tokenFile)

	services := []struct {
		name string
		new  func(*testing.T) http.Handler
	}{
		{"catalog", func(*testing.T) http.Handler { return httpapi.Catalog(nil) }},
		{"requests", func(*testing.T) http.Handler { return requestsapi.Requests(nil, nil) }},
		{"exchange", func(t *testing.T) http.Handler {
			handler, err := exchangeapi.Exchange(nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			return handler
		}},
	}
	for _, service := range services {
		t.Run(service.name, func(t *testing.T) {
			revision := "tireshop-" + service.name + "-00042-xyz"
			t.Setenv("K_REVISION", revision)
			path := "/api/" + service.name + "/revision"
			handler := service.new(t)

			check := func(handler http.Handler, method, path string, status int) string {
				t.Helper()
				response := httptest.NewRecorder()
				handler.ServeHTTP(response, httptest.NewRequest(method, path, nil))
				if response.Code != status {
					t.Fatalf("%s %s: got %d, want %d", method, path, response.Code, status)
				}
				if status == http.StatusOK || status == http.StatusServiceUnavailable {
					if got := response.Header().Get("Cache-Control"); got != "no-store" {
						t.Errorf("Cache-Control = %q, want no-store", got)
					}
					if got := response.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
						t.Errorf("Content-Type = %q, want JSON", got)
					}
				}
				return response.Body.String()
			}
			if got := check(handler, http.MethodGet, path, http.StatusOK); got != "{\"revision\":\""+revision+"\"}" {
				t.Errorf("unexpected revision response %q", got)
			}
			check(handler, http.MethodPost, path, http.StatusMethodNotAllowed)
			for _, other := range services {
				if other.name != service.name {
					check(handler, http.MethodGet, "/api/"+other.name+"/revision", http.StatusNotFound)
				}
			}

			t.Setenv("K_REVISION", "")
			check(service.new(t), http.MethodGet, path, http.StatusServiceUnavailable)
			const invalid = "unexpected/value"
			t.Setenv("K_REVISION", invalid)
			if got := check(service.new(t), http.MethodGet, path, http.StatusServiceUnavailable); strings.Contains(got, invalid) {
				t.Errorf("invalid revision was exposed in %q", got)
			}
		})
	}
}
