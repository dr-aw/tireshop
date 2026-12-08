package httpapi

import (
	"maps"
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

func TestCompareHTMLDescription(t *testing.T) {
	for _, kind := range []string{"tyre", "wheel"} {
		cols, specs := exchangeColumns(kind)
		for _, newBody := range []string{"<center><b>Текст</b></center>", ""} {
			before := map[string]string{}
			for _, col := range append(cols, specs...) {
				before[col.header] = ""
			}
			before["Артикул"], before["Название"], before["Описание"] = "TEST", "Test", "<h2>Текст</h2>"
			for _, col := range cols {
				if col.required && before[col.header] == "" {
					before[col.header] = "1"
				}
			}
			after := maps.Clone(before)
			after["Описание"] = newBody
			diff := compareBook(kind, []exchangexlsx.Row{{Number: 2, Values: after}}, []exchangeProduct{{Kind: kind, ID: "id", Available: true, Values: before}})
			row := diff.Rows[0]
			if row.Status != "update" || len(row.Changes) != 1 || row.Changes[0] != (exchangeChange{"Описание", before["Описание"], newBody}) || diff.Actions[row.Key].Values["Описание"] != newBody {
				t.Fatalf("%s: %+v", kind, row)
			}
		}
	}
}
