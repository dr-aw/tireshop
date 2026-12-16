//go:build integration

package httpapi

import (
	"context"
	"encoding/json/v2"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func testStorefrontOrder(t *testing.T, db *pgxpool.Pool, base string, call func(string, string, any, bool, int) []byte) {
	t.Helper()
	const photo = "aa000000-0000-4000-8000-000000000001"
	const tyre = "aa000000-0000-4000-8000-000000000002"
	const wheel = "aa000000-0000-4000-8000-000000000003"
	const hidden = "aa000000-0000-4000-8000-000000000004"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO catalog.products(product_id,name,kind,unit_price_rub,stock,is_available) VALUES
		($1,'Pin fixture A','tyre',100,1,true), ($2,'Pin fixture B','tyre',300,1,true),
		($3,'Pin fixture C','wheel',200,1,true), ($4,'Pin fixture D','wheel',400,1,false)`, photo, tyre, wheel, hidden)
	t.Cleanup(func() {
		_, _ = db.Exec(context.Background(), "DELETE FROM catalog.products WHERE name LIKE 'Pin fixture %'")
	})
	exec(`INSERT INTO catalog.product_images(product_id,position,source_path,source_sha256,webp_path,width,height)
		VALUES ($1,0,'pin','pin','/media/pin.webp',10,10)`, photo)
	order := base + "/api/admin/products/order"
	list := base + "/api/products?q=Pin+fixture"
	snapshot := base + "/api/products/snapshot"
	check := func(path string, want ...string) string {
		t.Helper()
		var result struct {
			Items []struct {
				ID string `json:"id"`
			} `json:"items"`
			Version any `json:"version"`
		}
		if err := json.Unmarshal(call("GET", path, nil, false, 200), &result); err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, item := range result.Items {
			if path != snapshot || slices.Contains([]string{photo, tyre, wheel, hidden}, item.ID) {
				got = append(got, item.ID)
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("%s: got %v, want %v", path, got, want)
		}
		version, _ := result.Version.(string)
		return version
	}
	var current struct {
		Version int64 `json:"version"`
	}
	if err := json.Unmarshal(call("GET", order, nil, false, 200), &current); err != nil {
		t.Fatal(err)
	}
	v := current.Version
	before := check(snapshot, photo, tyre, wheel)
	edit := storefrontOrderEdit{v, []string{wheel, tyre}}
	call("PUT", order, edit, false, 403)
	for _, invalid := range [][]string{{tyre, strings.ToUpper(tyre)}, {"bad"}, {hidden}, {"ffffffff-ffff-ffff-ffff-ffffffffffff"}} {
		call("PUT", order, storefrontOrderEdit{v, invalid}, true, 422)
	}
	call("PUT", order, edit, true, 200)
	call("PUT", order, storefrontOrderEdit{v, []string{}}, true, 409)
	check(order, wheel, tyre)
	check(list, wheel, tyre, photo)
	check(list+"&kind=tyre", tyre, photo)
	check(list+"&limit=1&offset=1", tyre)
	check(list+"&sort=unit_price_rub", photo, wheel, tyre)
	if check(snapshot, wheel, tyre, photo) == before {
		t.Fatal("reordering did not change snapshot hash")
	}
	exec("UPDATE catalog.products SET stock=0 WHERE product_id=$1", wheel)
	check(list, tyre, photo)
	call("PUT", order, storefrontOrderEdit{v + 1, []string{tyre, wheel}}, true, 200)
	exec("UPDATE catalog.products SET stock=1 WHERE product_id=$1", wheel)
	check(list, tyre, wheel, photo)
	exec("UPDATE catalog.products SET is_available=false WHERE product_id=$1", tyre)
	check(list, wheel, photo)
	check(snapshot, wheel, photo)
	call("PUT", order, storefrontOrderEdit{v + 2, []string{}}, true, 200)
	check(order)
	check(list, photo, wheel)
}
