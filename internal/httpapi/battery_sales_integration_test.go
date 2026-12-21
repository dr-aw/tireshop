//go:build integration

package httpapi

import (
	"strings"
	"testing"

	"tireshop/internal/catalogdata"
	"tireshop/internal/catalogsource"
	"tireshop/internal/requests"
	"tireshop/internal/requests/postgres"
)

func TestBatteryImportCheckoutAndReports(t *testing.T) {
	ctx := t.Context()
	catalog, orders := apiPools(t)
	store := postgres.New(orders)
	sku := "TEST-BATTERY-SALE"
	id := catalogsource.ProductID(sku)
	d := catalogdata.Details{SKU: sku, Kind: catalogdata.KindBattery, Brand: "Synthetic", UnitsPerSale: 1}
	batch := catalogsource.Batch{
		Hash: strings.Repeat("4", 64),
		Products: []catalogsource.Product{{
			ID: id, Name: "Test battery", Price: 5600, Stock: 2, Available: true, Details: d,
		}},
	}
	hash := strings.Repeat("b", 64)
	photos := []catalogsource.Media{{
		ProductID: id, SourcePath: "test.jpg", SHA256: hash,
		WebPPath: "/media/v4/" + sku + "/" + hash + "/full.webp", Width: 1440, Height: 1920,
	}}
	if changed, err := catalogsource.Publish(ctx, catalog, batch, photos); err != nil || !changed {
		t.Fatalf("publish: %v %v", changed, err)
	}
	web, err := store.Create(ctx, "00000000-0000-4000-8000-000000005111", postgres.Submission{
		CustomerName: "Synthetic", Phone: "+79000000000",
		Items: []requests.RequestedItem{{ProductID: id, Quantity: 1, ExpectedUnitPriceRub: 5600}},
	})
	if err != nil || web.Code != "created" {
		t.Fatalf("checkout: %+v %v", web, err)
	}
	for i, status := range []requests.Status{requests.Delivery, requests.Delivered} {
		saved, err := store.AdminEdit(ctx, web.RequestID, "staff", postgres.AdminEdit{Version: int64(i + 1), Status: status})
		if err != nil || len(saved.Items) != 1 || saved.Items[0].UnitLabel != "шт." || saved.TotalRub != 5600 {
			t.Fatalf("delivery: %+v %v", saved, err)
		}
	}
	sale, err := store.Sell(ctx, "staff", postgres.Sale{
		Key: "00000000-0000-4000-8000-000000005112", Channel: "direct",
		Items: []postgres.SaleItem{{ProductID: id, Quantity: 1, UnitPriceRub: 5400}},
	})
	if err != nil || sale.Code != "created" {
		t.Fatalf("sale: %+v %v", sale, err)
	}
	if _, err = catalog.Exec(ctx, "UPDATE catalog.products SET name='Edited',unit_price_rub=7500 WHERE product_id=$1", id); err != nil {
		t.Fatal(err)
	}
	if changed, err := catalogsource.Publish(ctx, catalog, batch, photos); err != nil || changed {
		t.Fatalf("retry: %v %v", changed, err)
	}
	var retained bool
	if err = catalog.QueryRow(ctx, `SELECT stock=0 AND name='Edited' AND unit_price_rub=7500 AND webp_path=$2
		FROM catalog.products JOIN catalog.product_images USING(product_id)
		WHERE product_id=$1`, id, photos[0].WebPPath).Scan(&retained); err != nil || !retained {
		t.Fatalf("retry lost stock, edits or photo: %v", err)
	}
	// Give both completed sales their own Irkutsk day, independent of other fixtures.
	if _, err = orders.Exec(ctx, `UPDATE requests.requests SET sold_at='2004-01-18 17:00:00+00'
		WHERE request_id IN ($1,$2) AND sold_at IS NOT NULL`, web.RequestID, sale.RequestID); err != nil {
		t.Fatal(err)
	}
	const day = "2004-01-19"
	period, err := postgres.ParsePeriod(day, day)
	if err != nil {
		t.Fatal(err)
	}
	list, err := store.AdminList(ctx, 0, []string{"delivered"}, "", &period)
	if err != nil || len(list.Items) != 2 || list.Daily[day] != (postgres.DayTotal{Quantity: "2", TotalRub: "11000"}) {
		t.Fatalf("daily: %+v %v", list, err)
	}
	groups, err := store.Finance(ctx, period)
	if err != nil || len(groups) != 2 {
		t.Fatalf("finance: %+v %v", groups, err)
	}
	for _, g := range groups {
		if g.Sales != 1 || g.Quantity != 1 || g.Amount != map[string]string{"direct": "5400", "site": "5600"}[g.Channel] {
			t.Fatalf("finance group: %+v", g)
		}
	}
	detail, err := store.AdminGet(ctx, web.RequestID)
	if err != nil || len(detail.Request.Items) != 1 || detail.Request.Items[0].Name != "Test battery" || detail.Request.Items[0].UnitPriceRub != 5600 {
		t.Fatalf("lost sale snapshot: %+v %v", detail, err)
	}
}

func TestBatteryImportRollsBackOnPreviouslyEnteredSKU(t *testing.T) {
	ctx := t.Context()
	catalog, _ := apiPools(t)
	const conflict = "TEST-BATTERY-EXISTING"
	const fresh = "TEST-BATTERY-UNUSED"
	// An admin-created product has the same SKU but a different UUID.
	if _, err := catalog.Exec(ctx, `INSERT INTO catalog.products(name,sku,kind,unit_price_rub,stock,is_available)
		VALUES('Existing product',$1,'battery',4200,0,false)`, conflict); err != nil {
		t.Fatal(err)
	}
	batch := catalogsource.Batch{Hash: strings.Repeat("5", 64)}
	for _, sku := range []string{fresh, conflict} {
		batch.Products = append(batch.Products, catalogsource.Product{
			ID: catalogsource.ProductID(sku), Name: "Incoming battery", Price: 5600, Stock: 1, Available: true,
			Details: catalogdata.Details{SKU: sku, Kind: catalogdata.KindBattery, UnitsPerSale: 1},
		})
	}
	if changed, err := catalogsource.Publish(ctx, catalog, batch, nil); err == nil || changed {
		t.Fatalf("expected a conflict: %v %v", changed, err)
	}
	var intact bool
	err := catalog.QueryRow(ctx, `SELECT
		EXISTS (SELECT FROM catalog.products WHERE sku=$1 AND unit_price_rub=4200 AND NOT is_available AND stock=0)
		AND NOT EXISTS (SELECT FROM catalog.products WHERE sku=$2)
		AND NOT EXISTS (SELECT FROM catalog.import_batches WHERE source_hash=$3)`,
		conflict, fresh, batch.Hash).Scan(&intact)
	if err != nil || !intact {
		t.Fatalf("partially imported conflicting batch: %v", err)
	}
}
