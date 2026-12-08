//go:build integration

package httpapi

import (
	"context"
	"errors"
	"net/http"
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

func (s *cleanupStore) DeleteWebP(_ context.Context, key string) error {
	s.calls <- key
	if strings.HasSuffix(key, "/catalog.webp") && !s.failed {
		s.failed = true
		return errors.New("synthetic storage failure")
	}
	return nil
}

func testPhotoRemoval(t *testing.T, pool *pgxpool.Pool, id string, p adminProduct, endpoint string,
	call func(string, string, any, bool, int) []byte,
) {
	t.Helper()
	ctx := t.Context()
	hash := strings.Repeat("a", 64)
	shared := "media/v4/shared/" + hash + "/"
	unique := "media/v4/removed/" + hash + "/upload-v1/"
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
	for _, suffix := range []string{"small.webp", "catalog.webp", "small.webp", "catalog.webp", "full.webp"} {
		select {
		case key := <-store.calls:
			if key != unique+suffix {
				t.Fatalf("unexpected delete %s, wanted %s", key, unique+suffix)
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
