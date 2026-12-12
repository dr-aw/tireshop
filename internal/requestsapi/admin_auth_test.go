package requestsapi

import "testing"

func TestSecureCookieDefault(t *testing.T) {
	t.Setenv("ADMIN_LOCAL_HTTP", "")
	if !cookieFor("x", 1).Secure {
		t.Fatal("insecure default cookie")
	}
}
