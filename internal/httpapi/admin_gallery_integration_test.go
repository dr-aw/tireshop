//go:build integration

package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"tireshop/internal/photoupload"
)

type cleanupStore struct {
	photoupload.Storage
	calls  chan string
	failed bool
}

func (s *cleanupStore) Original(context.Context, string) ([]byte, error) {
	return []byte("corrupt original"), nil
}

func (s *cleanupStore) DeleteWebP(_ context.Context, key string) error {
	s.calls <- key
	if strings.HasSuffix(key, "/catalog.webp") && !s.failed {
		s.failed = true
		return errors.New("synthetic storage failure")
	}
	return nil
}

func (s *cleanupStore) DeleteOriginal(_ context.Context, hash string) error {
	s.calls <- "originals/" + hash
	return nil
}

func testPhotoRemoval(t *testing.T, pool *pgxpool.Pool, id string, p adminProduct, endpoint string,
	call func(string, string, any, bool, int) []byte,
) {
	t.Helper()
	ctx := t.Context()
	hash := strings.Repeat("a", 64)
	shared := "media/v4/shared/" + hash + "/"
	uniqueHash := strings.Repeat("b", 64)
	unique := "media/v4/removed/" + uniqueHash + "/upload-v1/"
	other := newTestProduct(t, pool, 1)
	if _, err := pool.Exec(ctx, "UPDATE catalog.products SET sku='shared' WHERE product_id=$1", id); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO catalog.initial_product_photos(sku,position,source_path,source_sha256,width,height)
 VALUES ('shared',0,'shared',$1,10,10)`, hash); err != nil {
		t.Fatal(err)
	}
	_, err := pool.Exec(ctx, `INSERT INTO catalog.product_images
 (product_id,position,source_path,source_sha256,webp_path,width,height)
 VALUES ($1,2,'unique','unique',$3,10,10), ($1,3,'shared','shared',$4,10,10),
 ($2,0,'shared','shared',$5,10,10)`, id, other, "/"+unique+"full.webp", "/"+shared+"full.webp", shared+"small.webp")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO catalog.photo_uploads(product_id,sku,source_name,source_hash,status) VALUES($1,'removed','unique',$2,'ready')`, id, uniqueHash); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, "SELECT version FROM catalog.products WHERE product_id=$1", id).Scan(&p.Version); err != nil {
		t.Fatal(err)
	}
	p.PhotoOrder = []string{"a", "b"}
	p.RemovedPhotoIDs = []string{"unique", "shared"}
	conflict := p
	conflict.Version--
	call(http.MethodPut, endpoint, conflict, true, 409)
	conflict = p
	conflict.PhotoOrder = []string{"a", "shared"}
	call(http.MethodPut, endpoint, conflict, true, 422)

	var version int64
	var count int
	if err := pool.QueryRow(ctx, `SELECT version,(SELECT count(*) FROM catalog.photo_cleanup)
 FROM catalog.products WHERE product_id=$1`, id).Scan(&version, &count); err != nil || version != p.Version || count != 0 {
		t.Fatalf("conflicted save changed version or cleanup queue: %d, %d, %v", version, count, err)
	}

	call(http.MethodPut, endpoint, p, true, 200)
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM catalog.initial_product_photos WHERE sku='shared'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("removed photo can be reattached by the initial gallery: %d, %v", count, err)
	}
	var order []string
	if err := pool.QueryRow(ctx, `SELECT ARRAY(SELECT source_sha256 FROM catalog.product_images
 WHERE product_id=$1 ORDER BY position)`, id).Scan(&order); err != nil || !slices.Equal(order, p.PhotoOrder) {
		t.Fatalf("remaining photo order: %v, %v", order, err)
	}

	store := &cleanupStore{calls: make(chan string, 10)}
	worker := photoupload.New(pool, store)
	workerCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		worker.Run(workerCtx)
	}()
	defer func() {
		cancel()
		<-done
	}()

	deadline := time.After(12 * time.Second)
	for _, want := range []string{unique + "small.webp", unique + "catalog.webp", unique + "small.webp", unique + "catalog.webp", unique + "full.webp", "originals/" + uniqueHash} {
		select {
		case key := <-store.calls:
			if key != want {
				t.Fatalf("unexpected delete %s, wanted %s", key, want)
			}
		case <-deadline:
			t.Fatal("timed out waiting for cleanup retry")
		}
	}
	for {
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM catalog.photo_cleanup").Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count == 0 {
			break
		}
		select {
		case <-deadline:
			t.Fatal("cleanup queue did not drain")
		case <-time.After(20 * time.Millisecond):
		}
	}
	select {
	case key := <-store.calls:
		t.Fatalf("unexpected delete of shared key: %s", key)
	default:
	}

	// A status request must wake the idle worker and return its failure.
	var job string
	if err := pool.QueryRow(ctx, `INSERT INTO catalog.photo_uploads(product_id,sku,source_name,source_hash)
 VALUES($1,'test','bad.jpg',$2) RETURNING id::text`, id, strings.Repeat("f", 64)).Scan(&job); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	uploadRoutes(mux, pool, func(h http.HandlerFunc) http.HandlerFunc { return h }, worker)
	response := httptest.NewRecorder()
	mux.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/admin/products/"+id+"/photos/"+job, nil))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"status":"failed"`) ||
		!strings.Contains(response.Body.String(), "Контрольная сумма") {
		t.Fatalf("unexpected photo status: %d %s", response.Code, response.Body.String())
	}

	if err := pool.QueryRow(ctx, "SELECT version FROM catalog.products WHERE product_id=$1", id).Scan(&p.Version); err != nil {
		t.Fatal(err)
	}
	call(http.MethodPut, endpoint, map[string]any{
		"name": p.Name, "unit_price_rub": p.UnitPriceRub, "stock": p.Stock, "available": p.Available,
		"version": p.Version, "photo_order": []string{}, "removed_photo_ids": p.PhotoOrder,
	}, true, 200)
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM catalog.product_images WHERE product_id=$1", id).Scan(&count); err != nil || count != 0 {
		t.Fatalf("gallery is not empty: %d, %v", count, err)
	}
}
