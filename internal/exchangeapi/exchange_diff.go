package exchangeapi

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"tireshop/internal/exchangecontract"
	"tireshop/internal/exchangexlsx"
)

type Change struct {
	Field  string `json:"field"`
	Before string `json:"before"`
	After  string `json:"after"`
}
type Row struct {
	Key     string   `json:"key"`
	SKU     string   `json:"sku"`
	Name    string   `json:"name"`
	Status  string   `json:"status"`
	Message string   `json:"message,omitempty"`
	Changes []Change `json:"changes"`
}
type exchangeDraft struct {
	Missing   []string                           `json:"missingColumns,omitempty"`
	EmptyBook bool                               `json:"emptyBook"`
	Kind      string                             `json:"kind"`
	Rows      []Row                              `json:"rows"`
	Expected  map[string]int64                   `json:"expected"`
	Actions   map[string]exchangecontract.Action `json:"actions"`
}

func compareBook(kind string, rows []exchangexlsx.Row, products []exchangecontract.Product) exchangeDraft {
	d := exchangeDraft{EmptyBook: len(rows) == 0, Kind: kind, Rows: []Row{}, Expected: map[string]int64{}, Actions: map[string]exchangecontract.Action{}}
	bySKU := map[string]exchangecontract.Product{}
	seen := map[string]int{}
	ambiguous := map[string]bool{}
	unresolvedSKU := false
	common, specs := exchangecontract.Columns(kind)
	columns := append(common, specs...)
	for _, p := range products {
		if sku := strings.TrimSpace(p.Values["Артикул"]); sku != "" {
			if _, ok := bySKU[sku]; ok {
				ambiguous[sku] = true
			}
			bySKU[sku] = p
		}
		if p.Kind == kind {
			d.Expected[p.ID] = p.Version
		}
	}
	for _, r := range rows {
		seen[strings.TrimSpace(r.Values["Артикул"])]++
		unresolvedSKU = unresolvedSKU || r.UncertainSKU
	}
	for _, r := range rows {
		sku := strings.TrimSpace(r.Values["Артикул"])
		p, exists := bySKU[sku]
		values := make(map[string]string, len(columns))
		for _, col := range columns {
			value, present := r.Values[col.Header]
			if !present {
				value = p.Values[col.Header]
			}
			values[col.Header] = value
		}
		_, fieldError := exchangecontract.Values(columns, values)
		line := Row{Key: fmt.Sprintf("row-%d", r.Number), SKU: sku, Name: values["Название"], Status: "error", Message: r.Error, Changes: []Change{}}
		switch {
		case sku == "":
			line.Message = "Строка без артикула"
		case ambiguous[sku]:
			line.Message = "Неоднозначный артикул в каталоге"
		case seen[sku] > 1:
			line.Message = "Артикул повторяется в книге"
		case exists && p.Kind != kind:
			line.Message = "Артикул принадлежит другой категории"
		case r.Error != "":
		case fieldError != nil:
			line.Message = fieldError.Error()
		case exists && kind == "wheel" && exchangecontract.ComparableField("Количество дисков в комплекте", values["Количество дисков в комплекте"]) != exchangecontract.ComparableField("Количество дисков в комплекте", p.Values["Количество дисков в комплекте"]):
			line.Message = "Количество дисков в комплекте существующего товара зафиксировано"
		default:
			values["Артикул"] = sku
			for _, field := range slices.Sorted(maps.Keys(values)) {
				before, after := p.Values[field], values[field]
				if exchangecontract.ComparableField(field, before) != exchangecontract.ComparableField(field, after) {
					line.Changes = append(line.Changes, Change{field, before, after})
				} else if exists {
					values[field] = before
				}
			}
			positive := exchangecontract.HasStock(kind, values)
			if exists && positive && !exchangecontract.HasStock(kind, p.Values) {
				line.Message = "Восстановить из архива и опубликовать"
			}
			if exists && !positive && len(line.Changes) > 0 {
				line.Message = "Нулевой остаток — товар будет в архиве"
			}
			if exists && positive && !p.Available {
				line.Changes = append(line.Changes, Change{"Доступность", "Отключён", "Доступен"})
			}
			switch {
			case !exists:
				line.Status = "add"
			case len(line.Changes) > 0:
				line.Status = "update"
			case line.Message != "":
				line.Status = "error"
			default:
				line.Status = "same"
			}
			if line.Status == "add" || line.Status == "update" {
				d.Actions[line.Key] = exchangecontract.Action{Type: line.Status, ID: p.ID, Values: values}
			}
		}
		if line.Status == "error" {
			line.Message = fmt.Sprintf("Строка %d. %s", r.Number, line.Message)
		}
		d.Rows = append(d.Rows, line)
	}
	for _, p := range products {
		sku := strings.TrimSpace(p.Values["Артикул"])
		if p.Kind != kind || !p.Available || !exchangecontract.HasStock(kind, p.Values) || (sku != "" && seen[sku] > 0) {
			continue
		}
		line := Row{Key: p.ID, SKU: sku, Name: p.Values["Название"], Changes: []Change{}}
		switch {
		case sku == "":
			line.Status, line.Message = "error", "У карточки в каталоге отсутствует артикул"
		case seen[""] > 0 || unresolvedSKU || ambiguous[sku]:
			line.Status, line.Message = "error", "Для отключения нужны однозначные артикулы"
		default:
			line.Status, line.Message = "disable", "Отсутствует в файле"
			line.Changes = []Change{{"Доступность", "Доступен", "Отключён"}}
			d.Actions[line.Key] = exchangecontract.Action{Type: "disable", ID: p.ID}
		}
		d.Rows = append(d.Rows, line)
	}
	return d
}
