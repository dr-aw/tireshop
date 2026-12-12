package exchangeapi

import (
	"maps"
	"testing"

	"tireshop/internal/exchangecontract"
	"tireshop/internal/exchangexlsx"
)

func TestCompareBookRestoresHiddenProductInWorkbook(t *testing.T) {
	values := map[string]string{"Артикул": "01", "Название": "Шина", "Цена": "500", "Количество": "2"}
	products := []exchangecontract.Product{
		{ID: "hidden", Kind: "tyre", Values: values},
		{ID: "hidden-absent", Kind: "tyre", Values: map[string]string{"Артикул": "02"}},
		{ID: "visible-absent", Kind: "tyre", Available: true, Values: map[string]string{"Артикул": "03", "Количество": "1"}},
		{ID: "wheel", Kind: "wheel", Available: true, Values: map[string]string{"Артикул": "04"}},
	}
	rows := []exchangexlsx.Row{{Number: 2, Values: values}}
	draft := compareBook("tyre", rows, products)
	if len(draft.Rows) != 2 || len(draft.Actions) != 2 {
		t.Fatalf("unexpected comparison: %+v", draft)
	}
	update, disable := draft.Rows[0], draft.Rows[1]
	if action := draft.Actions[update.Key]; update.Status != "update" || action.Type != "update" || action.ID != "hidden" ||
		len(update.Changes) != 1 || update.Changes[0] != (Change{"Доступность", "Отключён", "Доступен"}) {
		t.Fatalf("unexpected reactivation: %+v, action %+v", update, action)
	}
	if disable.Status != "disable" || disable.Key != "visible-absent" {
		t.Fatalf("unexpected disable: %+v", disable)
	}
	if len(draft.Expected) != 3 {
		t.Fatalf("expected a snapshot of the whole tyre category: %+v", draft.Expected)
	}
}

func TestCompareHTMLDescription(t *testing.T) {
	for _, kind := range []string{"tyre", "wheel"} {
		cols, specs := exchangecontract.Columns(kind)
		for _, newBody := range []string{"<center><b>Текст</b></center>", ""} {
			before := map[string]string{}
			for _, col := range append(cols, specs...) {
				before[col.Header] = ""
			}
			before["Артикул"], before["Название"], before["Описание"] = "TEST", "Test", "<h2>Текст</h2>"
			for _, col := range cols {
				if col.Required && before[col.Header] == "" {
					before[col.Header] = "1"
				}
			}
			after := maps.Clone(before)
			after["Описание"] = newBody
			diff := compareBook(kind, []exchangexlsx.Row{{Number: 2, Values: after}}, []exchangecontract.Product{{Kind: kind, ID: "id", Available: true, Values: before}})
			row := diff.Rows[0]
			if row.Status != "update" || len(row.Changes) != 1 || row.Changes[0] != (Change{"Описание", before["Описание"], newBody}) || diff.Actions[row.Key].Values["Описание"] != newBody {
				t.Fatalf("%s: %+v", kind, row)
			}
		}
	}
}

func TestPriceOnlyWorkbook(t *testing.T) {
	values := map[string]string{"Артикул": "001", "Название": "Шина", "Цена": "100", "Количество": "3", "Описание": "Сохранить"}
	rows := []exchangexlsx.Row{
		{Number: 2, Values: map[string]string{"Артикул": "001", "Цена": "200"}},
		{Number: 3, Values: map[string]string{"Артикул": "002", "Цена": "200"}},
	}
	draft := compareBook("tyre", rows, []exchangecontract.Product{{ID: "id", Kind: "tyre", Available: true, Values: values}})
	update := draft.Rows[0]
	if update.Status != "update" || update.Name != "Шина" || len(update.Changes) != 1 || update.Changes[0].Field != "Цена" || draft.Actions[update.Key].Values["Описание"] != "Сохранить" || draft.Rows[1].Status != "error" {
		t.Fatal(draft.Rows)
	}
}

func TestArchivedProductsInPartialBooks(t *testing.T) {
	for _, kind := range []string{"tyre", "wheel"} {
		cols, specs := exchangecontract.Columns(kind)
		values := map[string]string{}
		var quantity string
		for _, col := range append(cols, specs...) {
			values[col.Header] = ""
			if col.Required {
				values[col.Header] = "1"
			}
			if col.Column == "stock" {
				quantity = col.Header
				values[quantity] = "0"
			}
		}
		products := []exchangecontract.Product{{ID: "original", Kind: kind, Available: true, Values: values}}
		if draft := compareBook(kind, nil, products); len(draft.Rows) != 0 {
			t.Fatal("missing archived SKU proposed for disable", kind)
		}
		products[0].Available = false
		row := exchangexlsx.Row{Number: 2, Values: map[string]string{"Артикул": "1", "Название": "Изменено"}}
		draft := compareBook(kind, []exchangexlsx.Row{row}, products)
		if line := draft.Rows[0]; line.Status != "update" || len(line.Changes) != 1 || draft.Actions[line.Key].Values[quantity] != "0" {
			t.Fatal(kind, line)
		}
		row.Values[quantity] = "3"
		draft = compareBook(kind, []exchangexlsx.Row{row}, products)
		if line := draft.Rows[0]; line.Message != "Восстановить из архива и опубликовать" || len(line.Changes) != 3 || draft.Actions[line.Key].ID != "original" {
			t.Fatal(kind, line)
		}
	}
}
