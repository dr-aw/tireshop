//go:build integration

package postgres

import (
	"errors"
	"testing"

	"tireshop/internal/requests"
)

func TestTextSales(t *testing.T) {
	ctx := testContext(t)
	store := New(requestsPool)
	input := fixture(t)
	id := input.Items[0].ProductID
	stock := func() int { return count(t, `SELECT stock FROM catalog.products WHERE product_id=$1`, id) }
	before := stock()
	sale := Sale{Key: newUUID(), Channel: "avito", Comment: " test ", TextItem: &TextItem{Day: "2001-01-02", Name: " Test ", Quantity: 3, UnitPriceRub: 150}}
	mixed := sale
	mixed.Items = []SaleItem{{id, 1, 100}}
	if _, err := store.Sell(ctx, "tester", mixed); !errors.Is(err, ErrInvalidSubmission) {
		t.Fatal("mixed", err)
	}
	first, err := store.Sell(ctx, "tester", sale)
	if err != nil {
		t.Fatal(err)
	}
	repeat, err := store.Sell(ctx, "tester", sale)
	if err != nil || first.RequestID != repeat.RequestID || stock() != before {
		t.Fatal("repeat or stock", err)
	}
	sale.TextItem.Name = "different"
	if _, err := store.Sell(ctx, "tester", sale); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatal("conflict", err)
	}
	detail, err := store.AdminGet(ctx, first.RequestID)
	r := detail.Request
	if err != nil || r.TotalRub != 450 || r.Comment != "test" || r.Channel != "avito" || r.Seller != "tester" || r.Status != requests.Delivered || len(r.Items) != 1 || r.Items[0].ProductID != "" || r.Items[0].Name != "Test" || r.Items[0].Quantity != 3 {
		t.Fatalf("detail: %+v %v", r, err)
	}
	p, _ := ParsePeriod("2001-01-02", "2001-01-02")
	list, err := store.AdminList(ctx, 0, nil, "avito", &p)
	if err != nil || list.Daily["2001-01-02"] != (DayTotal{"3", "450"}) {
		t.Fatal(list, err)
	}
	if _, err := store.AdminEdit(ctx, r.ID, "tester", AdminEdit{Version: r.Version, Status: requests.Cancelled, Comment: "test"}); err != nil {
		t.Fatal(err)
	}
	groups, err := store.Finance(ctx, p)
	if err != nil || len(groups) != 0 || stock() != before {
		t.Fatal("cancel", groups, err)
	}
	detail, err = store.AdminGet(ctx, r.ID)
	if err != nil || len(detail.History) != 1 || detail.History[0].Before.Items[0].Name != "Test" {
		t.Fatal("history", err)
	}
}

func TestImportSales(t *testing.T) {
	ctx := testContext(t)
	conn, err := requestsPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	key := newUUID()
	item := TextItem{Day: "2001-02-03", Name: "Test", Quantity: 2, UnitPriceRub: 375}
	items := []TextItem{item, item}
	apply := func() (bool, error) { return ImportSales(ctx, conn.Conn(), key, "test import", items) }
	items[1].Day = "9999-01-01"
	if _, err := apply(); !errors.Is(err, ErrInvalidSubmission) || count(t, `SELECT count(*) FROM requests.requests WHERE comment='test import'`) != 0 {
		t.Fatal("partial batch", err)
	}
	items[1] = item
	if created, err := apply(); !created || err != nil {
		t.Fatal("first", err)
	}
	if created, err := apply(); created || err != nil {
		t.Fatal("repeat", err)
	}
	items[0].Quantity++
	if _, err := apply(); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatal("conflict", err)
	}
	period, _ := ParsePeriod(item.Day, item.Day)
	groups, err := New(requestsPool).Finance(ctx, period)
	if err != nil || len(groups) != 1 || groups[0] != (FinanceGroup{Day: item.Day, Channel: "direct", Quantity: 4, Sales: 2, Amount: "1500"}) {
		t.Fatal(groups, err)
	}
	if count(t, `SELECT count(*) FROM requests.requests JOIN requests.request_items USING (request_id) WHERE seller='Импорт' AND comment='test import' AND product_id IS NULL`) != 2 {
		t.Fatal("missing imported text deals")
	}
}
