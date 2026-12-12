// Package exchangecontract defines the catalog snapshot and publication API.
package exchangecontract

import (
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"tireshop/internal/catalogdata"
)

type Product struct {
	ID        string            `json:"id"`
	Kind      string            `json:"kind"`
	Version   int64             `json:"version"`
	Available bool              `json:"available"`
	Values    map[string]string `json:"values"`
}

func HasStock(kind string, values map[string]string) bool {
	header := "Количество"
	if kind == "wheel" {
		header = "Количество комплектов"
	}
	n, err := strconv.ParseInt(strings.TrimSpace(values[header]), 10, 64)
	return err == nil && n > 0
}

type Command struct {
	ID       string           `json:"id"`
	Kind     string           `json:"kind"`
	Expected map[string]int64 `json:"expected"`
	Actions  []Action         `json:"actions"`
}

type Action struct {
	Type   string            `json:"type"`
	ID     string            `json:"id"`
	Values map[string]string `json:"values"`
}

type ValidationError string

func (e ValidationError) Error() string { return string(e) }

type Column struct {
	Header     string
	Projection string
	Column     string
	SQLType    string
	Required   bool
}

var exchangeCommon = []Column{
	{"Артикул", "sku", "sku", "text", true},
	{"Название", "name", "name", "text", true},
	{"Описание", "description", "description", "text", false},
	{"Место", "location", "location", "text", false},
}

var exchangeTyre = []Column{
	{"Бренд", "brand", "brand", "text", false},
	{"Модель", "model", "model", "text", false},
	{"Год выпуска", "production_year", "production_year", "integer", false},
	{"Цена", "unit_price_rub", "unit_price_rub", "bigint", true},
	{"Количество", "stock", "stock", "bigint", true},
}

var exchangeWheel = []Column{
	{"Количество дисков в комплекте", "units_per_sale", "units_per_sale", "integer", true},
	{"Количество комплектов", "stock", "stock", "bigint", true},
	{"Состояние", "condition", "condition", "text", false},
	{"Цена(Руб)", "unit_price_rub", "unit_price_rub", "bigint", true},
}

var exchangeTyreSpecs = []Column{
	{"Размер", "size", "size", "text", false},
	{"Сезонность", "season", "season", "text", false},
	{"Остаток", "tread_percent", "tread_percent", "numeric", false},
	{"Нагрузка", "load_index", "load_index", "text", false},
	{"Скоростной индекс", "speed_index", "speed_index", "text", false},
}

var exchangeWheelSpecs = []Column{
	{"Диаметр", "diameter", "diameter_inches", "numeric", false},
	{"Ширина", "width", "width_inches", "numeric", false},
	{"Вылет", "wheel_offset", "offset_mm", "numeric", false},
	{"Сверловка", "pcd", "pcd", "text", false},
	{"Тип", "wheel_type", "wheel_type", "text", false},
	{"Диаметр ЦО(Dia)", "center_bore", "center_bore_mm", "numeric", false},
}

func Columns(kind string) (product, specs []Column) {
	product = append([]Column{}, exchangeCommon...)
	if kind == "tyre" {
		return append(product, exchangeTyre...), exchangeTyreSpecs
	}
	return append(product, exchangeWheel...), exchangeWheelSpecs
}

var exchangeInteger = regexp.MustCompile(`^[+-]?[0-9]+$`)
var exchangeDecimal = regexp.MustCompile(`^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$`)

func Values(columns []Column, values map[string]string) ([]any, error) {
	args := make([]any, 0, len(columns))
	for _, col := range columns {
		value, ok := values[col.Header]
		trimmed := strings.TrimSpace(value)
		invalid := ValidationError("Проверьте значение в колонке «" + col.Header + "»")
		if !ok || strings.ContainsRune(value, 0) || (col.Required && trimmed == "") {
			return nil, invalid
		}
		if col.SQLType == "text" {
			switch col.Column {
			case "description":
				if err := catalogdata.ValidateHTML(value); err != nil {
					return nil, ValidationError("Описание: " + err.Error())
				}
			case "sku":
				if len(trimmed) > 80 {
					return nil, invalid
				}
				value = trimmed
			case "name":
				if utf8.RuneCountInString(trimmed) > 300 {
					return nil, invalid
				}
				value = trimmed
			}
			args = append(args, value)
			continue
		}
		if trimmed == "" {
			args = append(args, nil)
			continue
		}
		pattern := exchangeInteger
		if col.SQLType == "numeric" {
			trimmed = strings.ReplaceAll(trimmed, ",", ".")
			pattern = exchangeDecimal
		}
		if len(trimmed) > 80 || !pattern.MatchString(trimmed) {
			return nil, invalid
		}
		if err := checkExchangeNumber(col.Column, trimmed); err != nil {
			return nil, invalid
		}
		args = append(args, trimmed)
	}
	return args, nil
}

func checkExchangeNumber(column, value string) error {
	n, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return err
	}
	valid := true
	switch column {
	case "unit_price_rub", "stock":
		valid = n >= 0 && n <= 9007199254740991
	case "units_per_sale":
		valid = n >= 1 && n <= 100
	case "production_year":
		valid = n >= 1900 && n <= 2200
	case "diameter_inches":
		valid = n >= 11 && n <= 25
	case "tread_percent":
		valid = n >= 0 && n <= 100
	case "width_inches", "center_bore_mm":
		valid = n > 0 && n <= 10000
	}
	if !valid {
		return ValidationError("Значение вне диапазона")
	}
	return nil
}

func ComparableField(field, value string) string {
	value = strings.TrimSpace(strings.ReplaceAll(value, "\r\n", "\n"))
	switch field {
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
