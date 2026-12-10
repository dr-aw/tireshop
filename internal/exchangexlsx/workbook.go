// Package exchangexlsx reads and writes the v3 catalog workbook profiles.
package exchangexlsx

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/xuri/excelize/v2"
)

// Row holds worksheet coordinates, catalog cell values and any import diagnostic.
type Row struct {
	Number       int
	Values       map[string]string
	Error        string
	UncertainSKU bool
}

type profile struct {
	sheet   string
	headers []string
	numeric string
}

var profiles = map[string]profile{
	"tyre": {
		"Учёт шин",
		[]string{"Артикул", "Название", "Бренд", "Модель", "Год выпуска", "Размер", "Цена", "Количество", "Сезонность", "Остаток", "Нагрузка", "Скоростной индекс", "Описание", "Место"},
		"EGHJ",
	},
	"wheel": {
		"Каталог дисков",
		[]string{"Артикул", "Название", "Количество дисков в комплекте", "Количество комплектов", "Состояние", "Диаметр", "Ширина", "Вылет", "Сверловка", "Тип", "Диаметр ЦО(Dia)", "Цена(Руб)", "Описание", "Место"},
		"CDFGHKL",
	},
}

// Parse identifies the profile by sheet name and exact headers.
func Parse(data []byte) (kind string, rows []Row, err error) {
	return ParseWithMissing(data, nil)
}

func ParseWithMissing(data []byte, missing *[]string) (kind string, rows []Row, err error) {
	if len(data) > 32<<20 {
		return "", nil, fmt.Errorf("workbook exceeds 32 MiB")
	}
	options := excelize.Options{RawCellValue: true, UnzipSizeLimit: 64 << 20, UnzipXMLSizeLimit: 16 << 20}
	book, err := excelize.OpenReader(bytes.NewReader(data), options)
	if err != nil {
		return "", nil, err
	}
	defer book.Close()

	var p profile
	for _, sheet := range book.GetSheetList() {
		for candidate, expected := range profiles {
			if sheet == expected.sheet {
				if kind != "" {
					return "", nil, fmt.Errorf("Загрузите книгу одной категории")
				}
				kind, p = candidate, expected
			}
		}
	}
	if kind == "" {
		return "", nil, fmt.Errorf("В книге отсутствует лист «Учёт шин» или «Каталог дисков»")
	}

	iter, err := book.Rows(p.sheet)
	if err != nil {
		return "", nil, err
	}
	defer iter.Close()
	if !iter.Next() {
		return "", nil, fmt.Errorf("Отсутствует строка заголовков на листе «%s»", p.sheet)
	}
	headers, err := iter.Columns(options)
	if err != nil {
		return "", nil, err
	}
	known := make(map[string]int, len(p.headers))
	for index, header := range p.headers {
		known[header] = index
	}
	ignored := map[int]bool{}
	columns := make(map[int]int, len(known))
	for column, header := range headers {
		if header == "Фото" {
			ignored[column] = true
			continue
		}
		if header == "" {
			continue
		}
		index, ok := known[header]
		if !ok {
			return "", nil, fmt.Errorf("Неизвестный или повторный столбец «%s»", header)
		}
		columns[column] = index
		delete(known, header)
	}
	for _, header := range p.headers {
		if _, absent := known[header]; absent {
			if header == "Артикул" {
				return "", nil, fmt.Errorf("Отсутствует обязательный столбец «Артикул»")
			}
			if missing != nil {
				*missing = append(*missing, header)
			}
		}
	}

	seen := make(map[string]int)
	for number := 2; iter.Next(); number++ {
		cells, err := iter.Columns(options)
		if err != nil {
			return "", nil, err
		}
		row := Row{Number: number, Values: make(map[string]string, len(p.headers))}
		for _, index := range columns {
			row.Values[p.headers[index]] = ""
		}
		active := false
		for column, raw := range cells {
			if ignored[column] {
				continue
			}
			ref, err := excelize.CoordinatesToCellName(column+1, number)
			if err != nil {
				return "", nil, err
			}
			formula, err := book.GetCellFormula(p.sheet, ref)
			if err != nil {
				return "", nil, err
			}
			if strings.TrimSpace(raw) == "" && formula == "" {
				continue
			}
			active = true
			index, ok := columns[column]
			if !ok {
				row.addError(ref + ": данные без заголовка")
				continue
			}
			value := raw
			cellType, err := book.GetCellType(p.sheet, ref)
			if err != nil {
				return "", nil, err
			}
			priorError := row.Error
			if cellType == excelize.CellTypeError {
				row.addError(ref + ": ошибка Excel " + raw)
			} else if formula != "" {
				if calculated, valid := checkFormula(book, kind, p.sheet, ref, number, index, formula); !valid {
					row.addError(ref + ": неподдерживаемая формула или ошибка пересчёта")
				} else if raw != "" && raw != calculated {
					row.addError(ref + ": результат формулы не совпадает с кешем")
				} else {
					value = calculated
				}
			}
			if index == 0 && row.Error != priorError {
				row.UncertainSKU = true
			}
			value = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(value)
			if index == 0 {
				value = strings.TrimSpace(value)
			}
			if value != "" && p.isNumeric(index) {
				if normalized, ok := decimal(value); ok {
					value = normalized
				} else {
					row.addError(ref + ": некорректное число")
				}
			}
			row.Values[p.headers[index]] = value
		}
		if !active {
			continue
		}
		sku := row.Values["Артикул"]
		if sku == "" {
			row.addError("отсутствует артикул")
		} else if previous, exists := seen[sku]; exists {
			row.addError("повторный артикул")
			if rows[previous].Error == "" || !strings.Contains(rows[previous].Error, "повторный артикул") {
				rows[previous].addError("повторный артикул")
			}
		} else {
			seen[sku] = len(rows)
		}
		if name, present := row.Values["Название"]; present && strings.TrimSpace(name) == "" {
			row.addError("отсутствует название")
		}
		rows = append(rows, row)
	}
	return kind, rows, iter.Error()
}

func (r *Row) addError(message string) {
	if r.Error != "" {
		r.Error += "; "
	}
	r.Error += message
}

func (p profile) isNumeric(index int) bool {
	return strings.ContainsRune(p.numeric, rune('A'+index))
}

func wheelFormula(row int) string {
	return fmt.Sprintf(`IF(J%d="Штампованный","S","A")&IF(E%d="б/у","U","N")&"-"&INT(F%d)&TEXT(ROW()-1,"00")`, row, row, row)
}

var cellReference = regexp.MustCompile(`^[A-Z]{1,3}[1-9][0-9]{0,6}$`)

func checkFormula(book *excelize.File, kind, sheet, ref string, row, index int, formula string) (string, bool) {
	if kind != "wheel" {
		return "", false
	}
	switch {
	case cellReference.MatchString(formula):
		target, err := book.GetCellFormula(sheet, formula)
		if err != nil || target != "" {
			return "", false
		}
		value, err := book.GetCellValue(sheet, formula, excelize.Options{RawCellValue: true})
		return value, err == nil
	case index == 0 && strings.EqualFold(formula, wheelFormula(row)):
		for _, column := range []string{"E", "F", "J"} {
			target, err := book.GetCellFormula(sheet, column+strconv.Itoa(row))
			if err != nil || target != "" && !cellReference.MatchString(target) {
				return "", false
			}
			if target != "" {
				nested, err := book.GetCellFormula(sheet, target)
				if err != nil || nested != "" {
					return "", false
				}
			}
		}
		value, err := book.CalcCellValue(sheet, ref, excelize.Options{RawCellValue: true})
		return value, err == nil
	default:
		return "", false
	}
}

var decimalSyntax = regexp.MustCompile(`^([+-]?)([0-9]*)(?:[.,]([0-9]*))?(?:[eE]([+-]?[0-9]+))?$`)

func decimal(value string) (string, bool) {
	parts := decimalSyntax.FindStringSubmatch(strings.TrimSpace(value))
	if parts == nil || parts[2]+parts[3] == "" {
		return "", false
	}
	exponent := 0
	if parts[4] != "" {
		var err error
		exponent, err = strconv.Atoi(parts[4])
		if err != nil || exponent < -308 || exponent > 308 {
			return "", false
		}
	}
	digits := parts[2] + parts[3]
	point := len(parts[2]) + exponent
	if point < 0 {
		digits, point = strings.Repeat("0", -point)+digits, 0
	}
	if point > len(digits) {
		digits += strings.Repeat("0", point-len(digits))
	}
	whole := strings.TrimLeft(digits[:point], "0")
	if whole == "" {
		whole = "0"
	}
	fraction := strings.TrimRight(digits[point:], "0")
	if fraction != "" {
		whole += "." + fraction
	}
	if parts[1] == "-" && whole != "0" {
		whole = "-" + whole
	}
	return whole, true
}
