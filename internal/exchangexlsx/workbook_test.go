package exchangexlsx

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
)

func TestExportRoundTrip(t *testing.T) {
	for _, kind := range []string{"tyre", "wheel"} {
		t.Run(kind, func(t *testing.T) {
			p := profiles[kind]
			stock, price := "Количество", "Цена"
			sheets := []string{p.sheet, "Справка", "Сводка"}
			if kind == "wheel" {
				stock, price = "Количество комплектов", "Цена(Руб)"
				sheets = []string{p.sheet}
			}
			input := make([]Row, 114)
			for i := range input {
				input[i].Values = map[string]string{
					"Артикул":  "000-" + string(rune('А'+i)),
					"Название": "  Название & <имя>\nстрока _x000A_  ",
					"Описание": "<h2>Шины и диски</h2>\n<center><b>Текст &amp; ещё</b></center>",
					stock:      "0",
				}
			}
			input[0].Values[price] = "2,500e2"
			for _, rows := range [][]Row{nil, input} {
				data, err := Export(kind, rows)
				if err != nil {
					t.Fatal(err)
				}
				book, err := excelize.OpenReader(bytes.NewReader(data))
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { book.Close() })
				header, err := book.GetRows(p.sheet)
				if err != nil || len(header) == 0 || !reflect.DeepEqual(header[0], p.headers) {
					t.Fatalf("unexpected workbook headers: %v", err)
				}
				props, err := book.GetDocProps()
				if err != nil || props.Creator != "gruztyres38.ru" || !reflect.DeepEqual(book.GetSheetList(), sheets) {
					t.Fatalf("unexpected metadata: %v, %v, %v", props, book.GetSheetList(), err)
				}
				gotKind, got, err := Parse(data)
				if err != nil || gotKind != kind || len(got) != len(rows) {
					t.Fatalf("Parse: %s, %d rows, %v", gotKind, len(got), err)
				}
				if kind == "tyre" {
					end := "2"
					if len(rows) > 0 {
						end = "115"
					}
					formula, _ := book.GetCellFormula("Сводка", "B5")
					if formula != "SUM('Учёт шин'!H2:H"+end+")" {
						t.Fatalf("summary formula: %q", formula)
					}
					validations, err := book.GetDataValidations(p.sheet)
					if err != nil || len(validations) != 2 || validations[0].Sqref != "I2:I"+end {
						t.Fatalf("validation: %v, %v", validations, err)
					}
				}
				if len(rows) == 0 {
					continue
				}
				firstStyle, _ := book.GetCellStyle(p.sheet, "A2")
				lastStyle, _ := book.GetCellStyle(p.sheet, "A115")
				if firstStyle == 0 || firstStyle != lastStyle {
					t.Fatalf("row styles: %d, %d", firstStyle, lastStyle)
				}
				for i, row := range got {
					if row.Number != i+2 || row.Error != "" || row.Values["Артикул"] != rows[i].Values["Артикул"] ||
						row.Values["Название"] != rows[i].Values["Название"] || row.Values["Описание"] != rows[i].Values["Описание"] || row.Values[stock] != "0" {
						t.Fatalf("row %d: %+v", i, row)
					}
				}
				if got[0].Values[price] != "250" || got[1].Values[price] != "" {
					t.Fatalf("price and blank: %q %q", got[0].Values[price], got[1].Values[price])
				}
			}
		})
	}
}

func TestWheelFormulaAndRowErrors(t *testing.T) {
	data, err := Export("wheel", []Row{
		{Values: map[string]string{"Артикул": "SU-1701", "Название": "Диск", "Диаметр": "17,5", "Тип": "Штампованный", "Состояние": "б/у"}},
		{},
		{Values: map[string]string{"Название": "Позиция без артикула"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	book, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	sheet := profiles["wheel"].sheet
	formula, _ := book.GetCellFormula(sheet, "A2")
	if formula != wheelFormula(2) {
		t.Fatalf("missing exported formula: %q", formula)
	}
	_, rows, err := Parse(data)
	if err != nil || len(rows) != 2 || rows[0].Error != "" || rows[1].Number != 4 || !strings.Contains(rows[1].Error, "артикул") {
		t.Fatalf("unexpected rows: %+v, %v", rows, err)
	}
	if err := book.SetCellStr(sheet, "J2", "Литой"); err != nil {
		t.Fatal(err)
	}
	modified, err := book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	_, rows, err = Parse(modified.Bytes())
	if err != nil || len(rows) != 2 || !strings.Contains(rows[0].Error, "кешем") {
		t.Fatalf("stale formula cache: %+v, %v", rows, err)
	}
	if err := book.SetCellStr(sheet, "B1", "Артикул"); err != nil {
		t.Fatal(err)
	}
	modified, err = book.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := Parse(modified.Bytes()); err == nil {
		t.Fatal("duplicate header accepted")
	}
}

func TestOriginals(t *testing.T) {
	dir := os.Getenv("EXCHANGE_XLSX_ORIGINALS")
	if dir == "" {
		t.Skip("set EXCHANGE_XLSX_ORIGINALS to the local v3 workbook directory")
	}
	for _, tc := range []struct {
		name, kind string
		count      int
	}{
		{"Каталог27.11.xlsx", "tyre", 112},
		{"Каталог Диски.xlsx", "wheel", 20},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			data, err := os.ReadFile(filepath.Join(dir, tc.name))
			if err != nil {
				t.Fatal(err)
			}
			kind, rows, err := Parse(data)
			if err != nil || kind != tc.kind || len(rows) != tc.count {
				t.Fatalf("Parse: %s, %d rows, %v", kind, len(rows), err)
			}
			for _, row := range rows {
				if row.Error != "" {
					t.Errorf("row %d: %s", row.Number, row.Error)
				}
			}
			exported, err := Export(kind, rows)
			if err != nil {
				t.Fatal(err)
			}
			source, err := excelize.OpenReader(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			defer source.Close()
			output, err := excelize.OpenReader(bytes.NewReader(exported))
			if err != nil {
				t.Fatal(err)
			}
			defer output.Close()
			sheet := profiles[kind].sheet
			for _, row := range rows {
				before, err := source.GetRowHeight(sheet, row.Number)
				if err != nil {
					t.Fatal(err)
				}
				after, err := output.GetRowHeight(sheet, row.Number)
				if err != nil || before != after {
					t.Fatalf("row %d height: %v -> %v (%v)", row.Number, before, after, err)
				}
				for col := 1; col <= len(profiles[kind].headers); col++ {
					ref, _ := excelize.CoordinatesToCellName(col, row.Number)
					sourceCol := col
					if tc.kind == "tyre" && col >= 13 || tc.kind == "wheel" && col >= 14 {
						sourceCol++
					}
					sourceRef, _ := excelize.CoordinatesToCellName(sourceCol, row.Number)
					a, err := source.GetCellStyle(sheet, sourceRef)
					if err != nil {
						t.Fatal(err)
					}
					b, err := output.GetCellStyle(sheet, ref)
					if err != nil || a != b {
						t.Fatalf("style %s: %d -> %d (%v)", ref, a, b, err)
					}
				}
			}
			_, roundTrip, err := Parse(exported)
			if err != nil || len(roundTrip) != len(rows) {
				t.Fatalf("round trip: %d rows, %v", len(roundTrip), err)
			}
			for i, row := range rows {
				if !reflect.DeepEqual(row, roundTrip[i]) {
					t.Errorf("round trip changed row %d: %+v", row.Number, roundTrip[i])
				}
			}
		})
	}
}

func TestTextNeverBecomesFormula(t *testing.T) {
	for _, kind := range []string{"tyre", "wheel"} {
		values := []string{"=1+2", "+123", "-42", "@SUM(A1)", "\t=1+1", `<f>1+2</f> & "кавычки"`, "_x003D_1+2"}
		rows := make([]Row, len(values))
		for i, v := range values {
			rows[i].Values = map[string]string{"Артикул": string(rune('A' + i)), "Название": v, "Описание": v}
		}
		data, err := Export(kind, rows)
		if err != nil {
			t.Fatal(err)
		}
		book, err := excelize.OpenReader(bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { book.Close() })
		sheet := profiles[kind].sheet
		for i, v := range values {
			for _, col := range []int{2, 13} {
				ref, _ := excelize.CoordinatesToCellName(col, i+2)
				if formula, err := book.GetCellFormula(sheet, ref); err != nil || formula != "" {
					t.Fatalf("%s %s: expected plain text", kind, ref)
				}
				if got, err := book.GetCellValue(sheet, ref); err != nil || got != v {
					t.Fatalf("%s %s: text changed: %q", kind, ref, got)
				}
			}
		}
		if err := book.SetCellFormula(sheet, "B2", "1+2"); err != nil {
			t.Fatal(err)
		}
		buf, err := book.WriteToBuffer()
		if err != nil {
			t.Fatal(err)
		}
		_, parsed, err := Parse(buf.Bytes())
		if err != nil || len(parsed) == 0 || !strings.Contains(parsed[0].Error, "формул") {
			t.Fatalf("%s: unexpected formula accepted: %v", kind, err)
		}
		if _, err := Export(kind, []Row{{Values: map[string]string{profiles[kind].headers[profiles[kind].numeric[0]-'A']: "=1+2"}}}); err == nil {
			t.Fatal("invalid number accepted")
		}
	}
}
