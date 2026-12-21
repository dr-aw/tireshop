package main

import (
	"fmt"
	"strings"
	"testing"

	"tireshop/internal/catalogsource"
)

func TestPrepareBattery(t *testing.T) {
	row := catalogsource.Row{Number: 2}
	for i, v := range []string{"AKB-0001", "ExampleB24", "Example", "Кальциевый", "Прямая", "51А/ч", "471А", "B24", "Страна", "Новый", "5000"} {
		row.Cells = append(row.Cells, catalogsource.Cell{Ref: fmt.Sprintf("%c2", 'A'+i), Value: v})
	}
	rows := []catalogsource.Row{{Number: 1}, row, {Number: 50, Cells: []catalogsource.Cell{{Ref: "G50"}}}}
	book := catalogsource.Workbook{
		Source: "local/test.xlsx",
		Sheets: []catalogsource.Sheet{{Name: "test", Rows: rows}},
	}
	images := []photo{
		{"AKB-0001", "ExampleB24/1.jpg", strings.Repeat("a", 64), 1200, 800},
		{"AKB-0001", "ExampleB24/2.jpg", strings.Repeat("b", 64), 800, 1200},
	}
	batch, media, err := prepare(book, images)
	if err != nil || len(batch.Products) != 1 || len(media) != 2 {
		t.Fatalf("unexpected import %v %v %v", batch, media, err)
	}
	p := batch.Products[0]
	d := p.Details
	if p.Name != "Аккумулятор Example B24" || p.Stock != 1 || !p.Available || p.Price != 5000 ||
		d.Description != "" || d.Kind != "battery" || d.UnitsPerSale != 1 || d.Brand != "Example" ||
		d.Model != "B24" || d.CapacityAh == nil || *d.CapacityAh != 51 ||
		d.StartingCurrentA == nil || *d.StartingCurrentA != 471 || d.Polarity != "Прямая" ||
		d.Condition != "Новый" || d.Country != "Страна" || d.CaseSize != "B24" || d.BatteryType != "Кальциевый" {
		t.Fatalf("incorrect battery: %+v", p)
	}
	if media[1].ProductID != p.ID || media[1].WebPPath != "/media/v4/AKB-0001/"+images[1].Hash+"/full.webp" || media[1].Height != 1200 {
		t.Fatalf("incorrect binding: %+v", media)
	}
	for _, bad := range [][]photo{
		images[:1], {images[0], images[0]}, append(images, images[0]),
		{images[0], {SKU: "AKB-0002", Path: images[1].Path, Hash: images[1].Hash}},
		{images[0], {SKU: images[0].SKU, Path: "Wrong/2.jpg", Hash: images[1].Hash}},
	} {
		if _, _, err := prepare(book, bad); err == nil {
			t.Error("accepted invalid gallery")
		}
	}
	for i, v := range map[int]string{0: "BAD", 1: "", 4: "?", 5: "0А/ч", 6: "10.5А", 10: "1"} {
		old := row.Cells[i].Value
		row.Cells[i].Value = v
		if _, _, err := prepare(book, images); err == nil {
			t.Errorf("accepted invalid value at index %d", i)
		}
		row.Cells[i].Value = old
	}
}
