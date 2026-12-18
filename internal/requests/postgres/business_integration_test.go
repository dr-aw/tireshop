//go:build integration

package postgres

import (
	"errors"
	"testing"
)

func TestConcurrentSaleDebts(t *testing.T) {
	ctx := testContext(t)
	const actor = "synthetic-debt-operator"
	execSQL(t, adminPool, `INSERT INTO requests.admin_users(username,password_hash,active) VALUES ($1,'unused',false)`, actor)
	shop := New(requestsPool)
	id := fixture(t).Items[0].ProductID
	execSQL(t, catalogPool, `UPDATE catalog.products SET stock=5 WHERE product_id=$1`, id)
	sale, err := shop.Sell(ctx, actor, Sale{Key: newUUID(), Channel: "direct", Items: []SaleItem{{ProductID: id, Quantity: 1, UnitPriceRub: 1000}}})
	if err != nil {
		t.Fatal(err)
	}
	var day string
	if err := adminPool.QueryRow(ctx, `SELECT to_char(sold_at AT TIME ZONE 'Asia/Irkutsk','YYYY-MM-DD') FROM requests.requests WHERE request_id=$1`, sale.RequestID).Scan(&day); err != nil {
		t.Fatal(err)
	}
	defer execSQL(t, adminPool, `DELETE FROM requests.debts WHERE request_id=$1`, sale.RequestID)
	results := make(chan error, 2)
	race := func(a, b DebtInput, expected error) {
		t.Helper()
		start := make(chan struct{})
		for _, in := range []DebtInput{a, b} {
			go func() { <-start; _, err := shop.SaveDebt(ctx, actor, in, in.Version == 0); results <- err }()
		}
		close(start)
		first, second := <-results, <-results
		if first == nil {
			first, second = second, first
		}
		if !errors.Is(first, expected) || second != nil {
			t.Fatalf("wanted one success and %v, got %v and %v", expected, first, second)
		}
	}
	a := DebtInput{ID: newUUID(), RequestID: sale.RequestID, Debtor: "Example", BalanceRub: 900, OpenedOn: day}
	b := a
	b.ID = newUUID()
	race(a, b, ErrSaleDebtExists)
	page, err := shop.Debts(ctx, DebtFilter{RequestID: sale.RequestID})
	if err != nil || len(page.Items) != 1 {
		t.Fatal("sale link not unique", err)
	}
	a = page.Items[0].DebtInput
	b = a
	a.BalanceRub = 200
	b.BalanceRub = 400
	race(a, b, ErrVersion)
	d, err := shop.Debt(ctx, a.ID)
	if err != nil || d.Version != 2 || (d.BalanceRub != 200 && d.BalanceRub != 400) {
		t.Fatal("invalid concurrent edit", err)
	}
	if count(t, `SELECT stock FROM catalog.products WHERE product_id=$1`, id) != 4 {
		t.Fatal("debt changed stock")
	}
}
