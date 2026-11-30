package httpapi

import (
	"fmt"
	"maps"
	"math/big"
	"slices"
	"strings"

	"tireshop/internal/exchangexlsx"
)

type exchangeChange struct {
	Field  string `json:"field"`
	Before string `json:"before"`
	After  string `json:"after"`
}
type exchangeRow struct {
	Key     string           `json:"key"`
	SKU     string           `json:"sku"`
	Name    string           `json:"name"`
	Status  string           `json:"status"`
	Message string           `json:"message,omitempty"`
	Changes []exchangeChange `json:"changes"`
}
type exchangeDraft struct {
	EmptyBook bool                      `json:"emptyBook"`
	Kind      string                    `json:"kind"`
	Rows      []exchangeRow             `json:"rows"`
	Expected  map[string]int64          `json:"expected"`
	Actions   map[string]exchangeAction `json:"actions"`
}

func photoNames(value string) []string {
	var result []string
	for _, item := range strings.Split(value, ",") {
		if item = strings.TrimSpace(item); item != "" {
			result = append(result, item)
		}
	}
	return result
}
func comparableField(field, value string) string {
	value = strings.TrimSpace(strings.ReplaceAll(value, "\r\n", "\n"))
	switch field {
	case "Фото":
		return strings.Join(photoNames(value), ", ")
	case "Сверловка":
		return strings.NewReplacer("х", "x", "Х", "x", "*", "x", "X", "x").Replace(value)
	case "Цена", "Цена(Руб)", "Количество", "Количество комплектов", "Количество дисков в комплекте", "Год выпуска", "Остаток", "Диаметр", "Ширина", "Вылет", "Диаметр ЦО(Dia)":
		number, ok := new(big.Rat).SetString(strings.ReplaceAll(value, ",", "."))
		if ok {
			return number.RatString()
		}
	}
	return value
}

func compareBook(kind string, rows []exchangexlsx.Row, products []exchangeProduct) exchangeDraft {
	d := exchangeDraft{EmptyBook: len(rows) == 0, Kind: kind, Rows: []exchangeRow{}, Expected: map[string]int64{}, Actions: map[string]exchangeAction{}}
	bySKU := map[string]exchangeProduct{}
	seen := map[string]int{}
	ambiguous := map[string]bool{}
	unresolvedSKU := false
	common, specs := exchangeColumns(kind)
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
		if exists && !ambiguous[sku] && !r.UncertainSKU && p.Kind == kind && !p.Available {
			continue
		}
		_, fieldError := exchangeValues(columns, r.Values)
		line := exchangeRow{Key: fmt.Sprintf("row-%d", r.Number), SKU: sku, Name: r.Values["Название"], Status: "error", Message: r.Error, Changes: []exchangeChange{}}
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
		case exists && kind == "wheel" && comparableField("Количество дисков в комплекте", r.Values["Количество дисков в комплекте"]) != comparableField("Количество дисков в комплекте", p.Values["Количество дисков в комплекте"]):
			line.Message = "Количество дисков в комплекте существующего товара зафиксировано"
		default:
			values := maps.Clone(r.Values)
			values["Артикул"] = sku
			// XLSX references alone cannot create a verified image asset. Keep the
			// existing gallery and surface this explicitly alongside other changes.
			known := photoNames(p.Values["Фото"])
			for _, photo := range photoNames(values["Фото"]) {
				if !slices.Contains(known, photo) {
					line.Message = "Фото содержат неподготовленные файлы. Галерея сохранится без изменений."
					values["Фото"] = p.Values["Фото"]
					break
				}
			}
			for _, field := range slices.Sorted(maps.Keys(values)) {
				before, after := p.Values[field], values[field]
				if comparableField(field, before) != comparableField(field, after) {
					line.Changes = append(line.Changes, exchangeChange{field, before, after})
				} else if exists {
					values[field] = before
				}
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
				d.Actions[line.Key] = exchangeAction{line.Status, p.ID, values}
			}
		}
		if line.Status == "error" {
			line.Message = fmt.Sprintf("Строка %d. %s", r.Number, line.Message)
		}
		d.Rows = append(d.Rows, line)
	}
	for _, p := range products {
		sku := strings.TrimSpace(p.Values["Артикул"])
		if p.Kind != kind || !p.Available || (sku != "" && seen[sku] > 0) {
			continue
		}
		line := exchangeRow{Key: p.ID, SKU: sku, Name: p.Values["Название"], Changes: []exchangeChange{}}
		switch {
		case sku == "":
			line.Status, line.Message = "error", "У карточки в каталоге отсутствует артикул"
		case seen[""] > 0 || unresolvedSKU || ambiguous[sku]:
			line.Status, line.Message = "error", "Для отключения нужны однозначные артикулы"
		default:
			line.Status, line.Message = "disable", "Отсутствует в файле"
			line.Changes = []exchangeChange{{"Доступность", "Доступен", "Отключён"}}
			d.Actions[line.Key] = exchangeAction{Type: "disable", ID: p.ID}
		}
		d.Rows = append(d.Rows, line)
	}
	return d
}
