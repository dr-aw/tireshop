package httpapi

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"tireshop/internal/catalogdata"
)

type exchangeColumn struct {
	header     string
	projection string
	column     string
	sqlType    string
	required   bool
}

var exchangeCommon = []exchangeColumn{
	{"Артикул", "sku", "sku", "text", true},
	{"Название", "name", "name", "text", true},
	{"Описание", "description", "description", "text", false},
	{"Место", "location", "location", "text", false},
}

var exchangeTyre = []exchangeColumn{
	{"Бренд", "brand", "brand", "text", false},
	{"Модель", "model", "model", "text", false},
	{"Год выпуска", "production_year", "production_year", "integer", false},
	{"Цена", "unit_price_rub", "unit_price_rub", "bigint", true},
	{"Количество", "stock", "stock", "bigint", true},
}

var exchangeWheel = []exchangeColumn{
	{"Количество дисков в комплекте", "units_per_sale", "units_per_sale", "integer", true},
	{"Количество комплектов", "stock", "stock", "bigint", true},
	{"Состояние", "condition", "condition", "text", false},
	{"Цена(Руб)", "unit_price_rub", "unit_price_rub", "bigint", true},
}

var exchangeTyreSpecs = []exchangeColumn{
	{"Размер", "size", "size", "text", false},
	{"Сезонность", "season", "season", "text", false},
	{"Остаток", "tread_percent", "tread_percent", "numeric", false},
	{"Нагрузка", "load_index", "load_index", "text", false},
	{"Скоростной индекс", "speed_index", "speed_index", "text", false},
}

var exchangeWheelSpecs = []exchangeColumn{
	{"Диаметр", "diameter", "diameter_inches", "numeric", false},
	{"Ширина", "width", "width_inches", "numeric", false},
	{"Вылет", "wheel_offset", "offset_mm", "numeric", false},
	{"Сверловка", "pcd", "pcd", "text", false},
	{"Тип", "wheel_type", "wheel_type", "text", false},
	{"Диаметр ЦО(Dia)", "center_bore", "center_bore_mm", "numeric", false},
}

func exchangeColumns(kind string) (product, specs []exchangeColumn) {
	product = append([]exchangeColumn{}, exchangeCommon...)
	if kind == "tyre" {
		return append(product, exchangeTyre...), exchangeTyreSpecs
	}
	return append(product, exchangeWheel...), exchangeWheelSpecs
}

func exchangeProjection(kind string) string {
	product, specs := exchangeColumns(kind)
	var fields []string
	for _, col := range append(product, specs...) {
		fields = append(fields, "'"+col.header+"'", "coalesce(p."+col.projection+"::text,'')")
	}
	return "jsonb_build_object(" + strings.Join(fields, ",") + ")"
}

type exchangeQueryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func exchangeSnapshot(ctx context.Context, db exchangeQueryer, kind string) ([]exchangeProduct, error) {
	rows, err := db.Query(ctx, `SELECT p.product_id::text,p.kind,p.version,p.is_available,
 CASE p.kind WHEN 'tyre' THEN `+exchangeProjection("tyre")+` ELSE `+exchangeProjection("wheel")+` END
 FROM catalog.product_details p
 LEFT JOIN catalog.source_rows src ON src.product_id=p.product_id
 WHERE $1='' OR p.kind=$1 ORDER BY p.kind,src.row_number NULLS LAST,p.sku,p.product_id`, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products := []exchangeProduct{}
	for rows.Next() {
		var product exchangeProduct
		var raw []byte
		if err := rows.Scan(&product.ID, &product.Kind, &product.Version, &product.Available, &raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &product.Values); err != nil {
			return nil, err
		}
		products = append(products, product)
	}
	return products, rows.Err()
}

var exchangeInteger = regexp.MustCompile(`^[+-]?[0-9]+$`)
var exchangeDecimal = regexp.MustCompile(`^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$`)

func exchangeValues(columns []exchangeColumn, values map[string]string) ([]any, error) {
	args := make([]any, 0, len(columns))
	for _, col := range columns {
		value, ok := values[col.header]
		trimmed := strings.TrimSpace(value)
		invalid := exchangeValidation("Проверьте значение в колонке «" + col.header + "»")
		if !ok || strings.ContainsRune(value, 0) || (col.required && trimmed == "") {
			return nil, invalid
		}
		if col.sqlType == "text" {
			switch col.column {
			case "description":
				if err := catalogdata.ValidateHTML(value); err != nil {
					return nil, exchangeValidation("Описание: " + err.Error())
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
		if col.sqlType == "numeric" {
			trimmed = strings.ReplaceAll(trimmed, ",", ".")
			pattern = exchangeDecimal
		}
		if len(trimmed) > 80 || !pattern.MatchString(trimmed) {
			return nil, invalid
		}
		if err := checkExchangeNumber(col.column, trimmed); err != nil {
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
		return exchangeValidation("Значение вне диапазона")
	}
	return nil
}

func exchangeAssignments(columns []exchangeColumn) (names, params, assignments []string) {
	for i, col := range columns {
		param := fmt.Sprintf("$%d::text::%s", i+2, col.sqlType)
		names = append(names, col.column)
		params = append(params, param)
		assignments = append(assignments, col.column+"="+param)
	}
	return
}

func saveExchangeRow(ctx context.Context, tx pgx.Tx, kind string, previous exchangeProduct, action exchangeAction) error {
	productCols, specCols := exchangeColumns(kind)
	sku := strings.TrimSpace(action.Values["Артикул"])
	if (action.Type == "add" && action.ID != "") || (action.Type == "update" && sku != strings.TrimSpace(previous.Values["Артикул"])) {
		return exchangeValidation("Проверьте артикул и идентификатор товара")
	}
	productValues, err := exchangeValues(productCols, action.Values)
	if err != nil {
		return err
	}
	specValues, err := exchangeValues(specCols, action.Values)
	if err != nil {
		return err
	}
	if previous.ID != "" && kind == "wheel" && comparableField("Количество дисков в комплекте", action.Values["Количество дисков в комплекте"]) != comparableField("Количество дисков в комплекте", previous.Values["Количество дисков в комплекте"]) {
		return exchangeValidation("Количество дисков в комплекте существующего товара зафиксировано")
	}
	id := previous.ID
	names, params, assignments := exchangeAssignments(productCols)
	if action.Type == "add" {
		var exists bool
		if err = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM catalog.products WHERE btrim(sku)=$1)", sku).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return errExchangeStale
		}
		err = tx.QueryRow(ctx, "INSERT INTO catalog.products(kind,is_available,"+strings.Join(names, ",")+
			") VALUES($1,false,"+strings.Join(params, ",")+") RETURNING product_id::text", append([]any{kind}, productValues...)...).Scan(&id)
	} else {
		// The SKU identifies the reviewed row. Preserve its stored spelling.
		productValues[0] = previous.Values["Артикул"]
		_, err = tx.Exec(ctx, "UPDATE catalog.products SET is_available=true,version=version+1,"+strings.Join(assignments, ",")+
			" WHERE product_id=$1", append([]any{id}, productValues...)...)
	}
	if err != nil {
		return err
	}
	table := "catalog." + kind + "_specs"
	names, params, assignments = exchangeAssignments(specCols)
	for i, name := range names {
		assignments[i] = name + "=excluded." + name
	}
	if _, err = tx.Exec(ctx, "INSERT INTO "+table+"(product_id,"+strings.Join(names, ",")+
		") VALUES($1,"+strings.Join(params, ",")+") ON CONFLICT(product_id) DO UPDATE SET "+
		strings.Join(assignments, ","), append([]any{id}, specValues...)...); err != nil {
		return err
	}
	return nil
}
