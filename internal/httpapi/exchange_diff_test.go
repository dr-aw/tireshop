package httpapi

import (
	"testing"

	"tireshop/internal/exchangexlsx"
)

func TestCompareBookSkipsHiddenProducts(t *testing.T) {
	products := []exchangeProduct{
		{ID: "hidden", Kind: "wheel", Values: map[string]string{"Артикул": "01"}},
		{ID: "hidden-no-sku", Kind: "wheel"},
		{ID: "visible", Kind: "wheel", Available: true, Values: map[string]string{"Артикул": "02"}},
	}
	rows := []exchangexlsx.Row{{Number: 2, Values: map[string]string{"Артикул": "01", "Цена(Руб)": "500"}}}
	draft := compareBook("wheel", rows, products)
	if len(draft.Rows) != 1 || draft.Rows[0].Key != "visible" || draft.Rows[0].Status != "disable" || len(draft.Actions) != 1 {
		t.Fatalf("unexpected comparison: %+v", draft)
	}
	if len(draft.Expected) != len(products) {
		t.Fatal("snapshot must include hidden products for version checks")
	}
}
