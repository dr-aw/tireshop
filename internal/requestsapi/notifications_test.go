package requestsapi

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json/v2"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4"

	"tireshop/internal/requests/postgres"
)

func TestReleaseIdentity(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, nil)
	if err != nil {
		t.Fatal(err)
	}
	revision := strings.Repeat("a", 40)
	payload := `{"version":"1.2.1","revision":"` + revision + `"}`
	claims := map[string]any{
		"iss": actionsIssuer, "aud": "urn:tireshop:release:1.2.1", "exp": time.Now().Add(time.Minute).Unix(),
		"repository_id": "1425488627", "repository_owner_id": "170372128", "environment": "storefront",
		"ref": "refs/heads/main", "workflow_ref": "dr-aw/tireshop/.github/workflows/yandex-static.yml@refs/heads/main",
		"sha": revision, "workflow_sha": revision, "event_name": "workflow_run",
	}
	signed := func(t *testing.T, overrides map[string]any) string {
		t.Helper()
		fields := maps.Clone(claims)
		maps.Copy(fields, overrides)
		data, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		sig, err := signer.Sign(data)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := sig.CompactSerialize()
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	calls := 0
	var result error
	handler := verifiedRelease(&oidc.StaticKeySet{PublicKeys: []crypto.PublicKey{&key.PublicKey}}, func(ctx context.Context, v, r string) error {
		if v != "1.2.1" || r != revision {
			t.Error("wrong release")
		}
		calls++
		return result
	})
	check := func(t *testing.T, raw, body string, status int) {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "/internal/notifications/release", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+raw)
		out := httptest.NewRecorder()
		handler(out, r)
		if out.Code != status {
			t.Fatalf("got HTTP %d, expected %d", out.Code, status)
		}
	}
	for k, v := range map[string]any{
		"iss": "https://invalid.example", "exp": time.Now().Add(-time.Minute).Unix(),
		"repository_id": "0", "repository_owner_id": "0", "environment": "preview",
		"ref": "refs/heads/dev", "workflow_ref": "dr-aw/tireshop/.github/workflows/ci.yml@refs/heads/main",
		"workflow_sha": strings.Repeat("c", 40), "event_name": "pull_request", "aud": "unrelated",
	} {
		t.Run(k, func(t *testing.T) { check(t, signed(t, map[string]any{k: v}), payload, 403) })
	}
	raw := signed(t, nil)
	check(t, raw, strings.Replace(payload, revision, strings.Repeat("b", 40), 1), 403)
	check(t, raw, strings.Replace(payload, "1.2.1", "1.2.2", 1), 403)
	check(t, raw, strings.Replace(payload, "1.2.1", "01.2.1", 1), 400)
	check(t, raw[:strings.LastIndex(raw, ".")+1]+"AAAA", payload, 403)
	if calls != 0 {
		t.Fatal("unverified release reached storage")
	}
	check(t, raw, payload, 200)
	check(t, signed(t, map[string]any{"event_name": "schedule"}), payload, 200)
	check(t, signed(t, map[string]any{"event_name": "workflow_dispatch"}), payload, 200)
	result = postgres.ErrReleaseConflict
	check(t, raw, payload, 409)
	if calls != 4 {
		t.Fatal("missing verified calls")
	}
}
