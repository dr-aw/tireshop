//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/catalogdata"
	"tireshop/internal/httpcommon"
)

const batteryTestOrigin = "http://localhost:5173"

func batteryTestCatalog(t *testing.T, pool *pgxpool.Pool) http.Handler {
	t.Helper()
	session := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		httpcommon.WriteJSON(w, 200, httpcommon.Session{Username: "tester", Role: "admin"})
	}))
	t.Cleanup(session.Close)
	t.Setenv("ADMIN_SESSION_URL", session.URL)
	t.Setenv("APP_ORIGINS", batteryTestOrigin)
	return Catalog(pool)
}

func batteryTestRequest(t *testing.T, catalog http.Handler, method, path string, input, output any, status int) {
	t.Helper()
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(raw))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", batteryTestOrigin)
	r.Header.Set("X-Admin-Request", "1")
	r.AddCookie(&http.Cookie{Name: httpcommon.SessionCookie, Value: "synthetic-session"})
	w := httptest.NewRecorder()
	catalog.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s %s: HTTP %d, want %d: %s", method, path, w.Code, status, w.Body)
	}
	if output != nil {
		if err := json.Unmarshal(w.Body.Bytes(), output); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCatalogBatteryCategoryChanges(t *testing.T) {
	pool, requests := apiPools(t)
	ctx := t.Context()
	catalog := batteryTestCatalog(t, pool)
	const productID = "67befa9a-9b6e-43fa-b11b-375b6fb176b2"
	const bundleID = "67befa9a-9b6e-43fa-b11b-375b6fb176b3"
	t.Cleanup(func() {
		_, err := pool.Exec(context.Background(), `DELETE FROM catalog.products WHERE product_id IN ($1,$2)`, productID, bundleID)
		if err != nil {
			t.Error(err)
		}
	})
	price, stock, available := int64(100), int64(3), true
	capacity, current := 75, 650
	battery := catalogdata.Details{Kind: "battery", UnitsPerSale: 1, SKU: "TEST-BATTERY-1", Brand: "Fixture", Model: "Series",
		Condition: "new", CapacityAh: &capacity, StartingCurrentA: &current, Polarity: "Прямая", CaseSize: "L2", BatteryType: "AGM", Country: "Россия"}
	p := adminProduct{ID: productID, Name: "Synthetic battery", UnitPriceRub: &price, Stock: &stock, Available: &available, Details: &battery}
	batteryTestRequest(t, catalog, "POST", "/api/admin/products", p, &p, 201)
	assertDetails := func(want catalogdata.Details) {
		t.Helper()
		var product productDTO
		batteryTestRequest(t, catalog, "GET", "/api/products/"+productID, nil, &product, 200)
		if !reflect.DeepEqual(product.Details, want) || product.UnitLabel != "шт." || product.Stock != stock {
			t.Fatalf("unexpected persisted product: %+v", product)
		}
		var tyre, wheel, battery bool
		err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM catalog.tyre_specs WHERE product_id=$1),
 EXISTS(SELECT 1 FROM catalog.wheel_specs WHERE product_id=$1), EXISTS(SELECT 1 FROM catalog.battery_specs WHERE product_id=$1)`, productID).Scan(&tyre, &wheel, &battery)
		if err != nil || tyre != (want.Kind == "tyre") || wheel != (want.Kind == "wheel") || battery != (want.Kind == "battery") {
			t.Fatalf("subtypes for %s: tyre=%v wheel=%v battery=%v err=%v", want.Kind, tyre, wheel, battery, err)
		}
	}
	assertDetails(battery)
	endpoint := "/api/admin/products/" + productID
	previousVersion := p.Version
	battery.StartingCurrentA = nil
	p.Details = &battery
	batteryTestRequest(t, catalog, "PUT", endpoint, p, &p, 200)
	if p.Version <= previousVersion {
		t.Fatalf("battery update did not advance version: %d → %d", previousVersion, p.Version)
	}
	assertDetails(battery)

	var label string
	if err := requests.QueryRow(ctx, `SELECT unit_label FROM catalog.request_products_v1 WHERE product_id=$1`, productID).Scan(&label); err != nil || label != "шт." {
		t.Fatalf("request catalog contract: %q %v", label, err)
	}
	if _, err := requests.Exec(ctx, `SELECT * FROM catalog.battery_specs`); err == nil {
		t.Fatal("requests role accessed battery specs")
	}
	for _, sql := range []string{
		`UPDATE catalog.products SET units_per_sale=2 WHERE product_id=$1`,
		`UPDATE catalog.battery_specs SET capacity_ah=0 WHERE product_id=$1`,
		`UPDATE catalog.battery_specs SET starting_current_a=10001 WHERE product_id=$1`,
		`UPDATE catalog.battery_specs SET polarity='unknown' WHERE product_id=$1`,
		`INSERT INTO catalog.tyre_specs(product_id) VALUES($1)`,
	} {
		if _, err := pool.Exec(ctx, sql, productID); err == nil {
			t.Fatalf("database accepted %s", sql)
		}
	}

	mixed := battery
	mixed.Kind = "tyre"
	p.Details = &mixed
	batteryTestRequest(t, catalog, "PUT", endpoint, p, nil, 422)
	// This attempt fails in the database after the old subtype has been removed.
	tyre := catalogdata.Details{Kind: "tyre", UnitsPerSale: 1, SKU: battery.SKU, Brand: battery.Brand, Model: battery.Model, Condition: battery.Condition, Size: "205/85R26"}
	p.Details = &tyre
	batteryTestRequest(t, catalog, "PUT", endpoint, p, nil, 422)
	assertDetails(battery)
	tyre.Size = "205/85R16"
	var saved adminProduct
	batteryTestRequest(t, catalog, "PUT", endpoint, p, &saved, 200)
	batteryTestRequest(t, catalog, "PUT", endpoint, p, nil, 409)
	width, ratio, rim := 205.0, 85.0, 16.0
	tyre.TyreWidth, tyre.TyreWidthUnit, tyre.AspectRatio, tyre.RimDiameter = &width, "mm", &ratio, &rim
	assertDetails(tyre)
	if _, err := pool.Exec(ctx, `INSERT INTO catalog.battery_specs(product_id) VALUES($1)`, productID); err == nil {
		t.Fatal("database accepted battery specs on a tyre")
	}

	defaults := catalogdata.Details{Kind: "battery", UnitsPerSale: 1, SKU: battery.SKU, Brand: battery.Brand, Model: battery.Model, Condition: battery.Condition}
	saved.Details = &defaults
	batteryTestRequest(t, catalog, "PUT", endpoint, saved, nil, 200)
	assertDetails(defaults)

	p.ID, p.Version, p.Details = bundleID, 0, &catalogdata.Details{Kind: "wheel", UnitsPerSale: 4}
	batteryTestRequest(t, catalog, "POST", "/api/admin/products", p, &p, 201)
	p.Details = &catalogdata.Details{Kind: "battery", UnitsPerSale: 1}
	batteryTestRequest(t, catalog, "PUT", "/api/admin/products/"+bundleID, p, nil, 409)
	var bundle productDTO
	batteryTestRequest(t, catalog, "GET", "/api/products/"+bundleID, nil, &bundle, 200)
	if bundle.Details.Kind != "wheel" || bundle.Details.UnitsPerSale != 4 {
		t.Fatalf("bundle changed: %+v", bundle.Details)
	}
}

func TestCatalogBatteryQueries(t *testing.T) {
	pool, _ := apiPools(t)
	const name = "Synthetic fixture battery queries"
	_, err := pool.Exec(t.Context(), `WITH fixture(sku, capacity, current, polarity, case_size, battery_type, country, stock, visible) AS (VALUES
 ('BAT-QUERY-1', 9, 90, 'Прямая', 'L2', 'AGM', 'Япония', 3, true),
 ('BAT-QUERY-2', 60, 800, 'Обратная', 'D23', 'EFB', 'Россия', 2, true),
 ('BAT-QUERY-3', 100, 1000, 'Обратная', 'D31', 'EFB', 'Россия', 0, true),
 ('BAT-QUERY-4', 120, 1200, 'Обратная', 'D32', 'AGM', 'Китай', 8, false),
 ('BAT-QUERY-5', NULL, NULL, '', '', '', '', 2, true)
 ), products AS (
 INSERT INTO catalog.products(name,sku,kind,brand,model,condition,unit_price_rub,stock,is_available)
 SELECT $1,sku,'battery','Fixture brand','Fixture_Model','new',100,stock,visible FROM fixture RETURNING product_id,sku
 ) INSERT INTO catalog.battery_specs(product_id,capacity_ah,starting_current_a,polarity,case_size,battery_type,country)
 SELECT product_id,capacity,current,polarity,case_size,battery_type,country FROM products JOIN fixture USING(sku)`, name)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), `DELETE FROM catalog.products WHERE name=$1`, name); err != nil {
			t.Error(err)
		}
	})
	catalog := batteryTestCatalog(t, pool)
	for _, endpoint := range []string{"/api/products", "/api/admin/products"} {
		admin := endpoint == "/api/admin/products"
		list := func(query string, want []string) {
			t.Helper()
			var result struct {
				Items []productDTO `json:"items"`
				Total int          `json:"total"`
			}
			batteryTestRequest(t, catalog, "GET", endpoint+"?"+query, nil, &result, 200)
			var skus []string
			for _, item := range result.Items {
				skus = append(skus, item.Details.SKU)
			}
			if !slices.Equal(skus, want) || result.Total != len(want) {
				t.Fatalf("%s?%s: %v total %d, want %v", endpoint, query, skus, result.Total, want)
			}
		}
		want := []string{"BAT-QUERY-1", "BAT-QUERY-2", "BAT-QUERY-5"}
		capacity, current := []string{"9", "60"}, []string{"90", "800"}
		if admin {
			want = []string{"BAT-QUERY-1", "BAT-QUERY-2", "BAT-QUERY-3", "BAT-QUERY-4", "BAT-QUERY-5"}
			capacity, current = append(capacity, "100", "120"), append(current, "1000", "1200")
		}
		list("kind=battery&sort=capacity_ah&q=fixture_model", want)
		list("kind=battery&q=fixtureXmodel", nil)
		list("q="+url.QueryEscape("D23 EFB Россия"), []string{"BAT-QUERY-2"})
		list("kind=battery&brand=Fixture+brand&model=Fixture_Model&condition=new&capacity_ah=60&starting_current_a=800&polarity="+
			url.QueryEscape("Обратная")+"&case_size=D23&battery_type=EFB&country="+url.QueryEscape("Россия"), []string{"BAT-QUERY-2"})
		list("kind=battery&case_size=D2", nil)

		var facets struct {
			Options map[string][]string `json:"options"`
		}
		batteryTestRequest(t, catalog, "GET", endpoint+"/filters?kind=battery", nil, &facets, 200)
		if !slices.Equal(facets.Options["capacity_ah"], capacity) || !slices.Equal(facets.Options["starting_current_a"], current) ||
			!slices.Equal(facets.Options["polarity"], []string{"Обратная", "Прямая"}) || !slices.Equal(facets.Options["battery_type"], []string{"AGM", "EFB"}) ||
			slices.Contains(facets.Options["country"], "Китай") != admin || slices.Contains(facets.Options["case_size"], "D32") != admin ||
			len(facets.Options["diameter"])+len(facets.Options["size"])+len(facets.Options["tyre_width"]) != 0 {
			t.Fatalf("%s: unexpected facets: %v", endpoint, facets.Options)
		}
	}
	batteryTestRequest(t, catalog, "GET", "/api/products/selection?kind=battery", nil, nil, 400)
	var snapshot struct {
		Items []productDTO `json:"items"`
	}
	batteryTestRequest(t, catalog, "GET", "/api/products/snapshot", nil, &snapshot, 200)
	if !slices.ContainsFunc(snapshot.Items, func(p productDTO) bool {
		return p.Details.SKU == "BAT-QUERY-2" && p.Details.CapacityAh != nil && *p.Details.CapacityAh == 60
	}) || slices.ContainsFunc(snapshot.Items, func(p productDTO) bool { return p.Details.SKU == "BAT-QUERY-4" }) {
		t.Fatal("unexpected battery products in the storefront snapshot")
	}
}
