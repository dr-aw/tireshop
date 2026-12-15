//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json/v2"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"tireshop/internal/photoupload"
)

type materialStore struct {
	photoupload.Storage
	original string
	raw      []byte
	saved    chan string
	deleted  chan string
}

func (s *materialStore) SaveOriginal(_ context.Context, key string, data []byte) error {
	s.original, s.raw = key, data
	return nil
}
func (s *materialStore) Original(_ context.Context, key string) ([]byte, error) {
	if key != s.original {
		return nil, fmt.Errorf("unexpected original %s", key)
	}
	return s.raw, nil
}
func (s *materialStore) SaveWebP(_ context.Context, key string, data []byte) error {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || format != "webp" || (strings.HasSuffix(key, "body-v1.webp") && (cfg.Width != 5 || cfg.Height != 3)) {
		return fmt.Errorf("bad WebP")
	}
	s.saved <- key
	return nil
}
func (s *materialStore) DeleteOriginal(_ context.Context, key string) error {
	s.deleted <- key
	return nil
}

func TestMaterialPhotos(t *testing.T) {
	pool, _ := apiPools(t)
	store := &materialStore{saved: make(chan string, 3), deleted: make(chan string, 1)}
	worker := photoupload.New(pool, store)
	mux := http.NewServeMux()
	uploadRoutes(mux, pool, func(h http.HandlerFunc) http.HandlerFunc { return h }, worker)
	var raw bytes.Buffer
	if err := png.Encode(&raw, image.NewRGBA(image.Rect(0, 0, 5, 3))); err != nil {
		t.Fatal(err)
	}
	hash := fmt.Sprintf("%x", sha256.Sum256(raw.Bytes()))
	const endpoint = "/api/admin/materials/photos"
	call := func(method, path string, data []byte, code int) map[string]string {
		t.Helper()
		req := httptest.NewRequest(method, path, bytes.NewReader(data))
		req.Header.Set("X-Photo-Name", "test.png")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("%s %d %s", path, w.Code, w.Body)
		}
		var result map[string]string
		if code < 400 {
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	call("POST", endpoint, []byte("invalid"), 415)
	job := call("POST", endpoint, raw.Bytes(), 202)
	if job["status"] != "pending" || store.original != "materials/"+hash || !bytes.Equal(store.raw, raw.Bytes()) {
		t.Fatal("missing private upload")
	}
	product := newTestProduct(t, pool, 3)
	call("GET", "/api/admin/products/"+product+"/photos/"+job["id"], nil, 404)
	startWorker := func() func() {
		ctx, cancel := context.WithCancel(t.Context())
		done := make(chan struct{})
		go func() { defer close(done); worker.Run(ctx) }()
		stop := func() { cancel(); <-done }
		t.Cleanup(stop)
		return stop
	}
	stop := startWorker()
	status := call("GET", endpoint+"/status/"+job["id"], nil, 200)
	key := "media/v4/materials/" + hash + "/body-v1.webp"
	if status["status"] != "ready" || status["url"] != "/"+key {
		t.Fatalf("bad status %v", status)
	}
	select {
	case original := <-store.deleted:
		if original != "materials/"+hash || len(store.saved) != 1 || <-store.saved != key {
			t.Fatal("unexpected storage operations")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("temporary original not deleted")
	}
	stop()
	store.original = ""
	repeat := call("POST", endpoint, raw.Bytes(), 202)
	if repeat["id"] != job["id"] || repeat["status"] != "ready" || store.original != "" {
		t.Fatal("unexpected repeat upload")
	}
	var count int
	if err := pool.QueryRow(t.Context(), "SELECT count(*) FROM catalog.product_images WHERE source_sha256=$1", hash).Scan(&count); err != nil || count != 0 {
		t.Fatalf("unexpected gallery change %d %v", count, err)
	}

	// A gallery upload of the same bytes must still render all three variants.
	if _, err := pool.Exec(t.Context(), "UPDATE catalog.products SET sku='materials' WHERE product_id=$1", product); err != nil {
		t.Fatal(err)
	}
	gallery := call("POST", "/api/admin/products/"+product+"/photos", raw.Bytes(), 202)
	if gallery["id"] == job["id"] || store.original != hash {
		t.Fatal("gallery reused the material job or original")
	}
	call("GET", endpoint+"/status/"+gallery["id"], nil, 404)
	startWorker()
	for _, variant := range []string{"small", "catalog", "full"} {
		select {
		case path := <-store.saved:
			if path != "media/v4/materials/"+hash+"/upload-v1/"+variant+".webp" {
				t.Fatalf("unexpected gallery key %s", path)
			}
		case <-time.After(20 * time.Second):
			t.Fatal("missing gallery variant", variant)
		}
	}
	statusBody := httptest.NewRecorder()
	mux.ServeHTTP(statusBody, httptest.NewRequest("GET", "/api/admin/products/"+product+"/photos/"+gallery["id"], nil))
	if statusBody.Code != 200 || !strings.Contains(statusBody.Body.String(), `"status":"ready"`) {
		t.Fatalf("gallery status %s", statusBody.Body)
	}
}
