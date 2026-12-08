package httpapi

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"path"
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
	fields := []string{"'Фото'", "coalesce(b.exchange_photo_text, gallery.names,'')"}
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
 FROM catalog.product_details p JOIN catalog.products b USING (product_id)
 LEFT JOIN catalog.source_rows src ON src.product_id=p.product_id
 LEFT JOIN LATERAL (
  SELECT string_agg(regexp_replace(translate(source_path,chr(92),'/'),'^.*/',''), ', ' ORDER BY position) AS names
  FROM catalog.product_images i WHERE i.product_id=p.product_id
 ) gallery ON true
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
	photos, ok := action.Values["Фото"]
	if !ok || strings.ContainsRune(photos, 0) || len(action.Values) != len(productCols)+len(specCols)+1 {
		return exchangeValidation("Ожидаются все колонки книги")
	}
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
		if strings.TrimSpace(photos) != "" {
			return exchangeValidation("Для новой карточки сначала подготовьте изображения")
		}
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
		_, err = tx.Exec(ctx, "UPDATE catalog.products SET version=version+1,"+strings.Join(assignments, ",")+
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
	if previous.ID != "" && photos != previous.Values["Фото"] {
		if err = reorderExchangePhotos(ctx, tx, id, photos); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, "UPDATE catalog.products SET exchange_photo_text=$2 WHERE product_id=$1 AND exchange_photo_text IS DISTINCT FROM $2", id, photos)
	return err
}

type exchangeImage struct {
	source, hash, webp string
	width, height      int
}

func reorderExchangePhotos(ctx context.Context, tx pgx.Tx, id, raw string) error {
	rows, err := tx.Query(ctx, `SELECT source_path,source_sha256,webp_path,width,height
 FROM catalog.product_images WHERE product_id=$1`, id)
	if err != nil {
		return err
	}
	images := map[string][]exchangeImage{}
	for rows.Next() {
		var im exchangeImage
		if err := rows.Scan(&im.source, &im.hash, &im.webp, &im.width, &im.height); err != nil {
			rows.Close()
			return err
		}
		name := path.Base(strings.ReplaceAll(im.source, "\\", "/"))
		images[name] = append(images[name], im)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	selected := []exchangeImage{}
	if strings.TrimSpace(raw) != "" {
		for _, name := range strings.Split(raw, ",") {
			name = strings.TrimSpace(name)
			matches := images[name]
			if name == "" || len(matches) != 1 {
				return exchangeValidation("Неизвестное, повторное или неоднозначное имя фото")
			}
			selected = append(selected, matches[0])
			delete(images, name)
		}
	}
	if _, err = tx.Exec(ctx, "DELETE FROM catalog.product_images WHERE product_id=$1", id); err != nil {
		return err
	}
	for i, im := range selected {
		if _, err = tx.Exec(ctx, `INSERT INTO catalog.product_images(product_id,position,source_path,source_sha256,webp_path,width,height)
  VALUES($1,$2,$3,$4,$5,$6,$7)`, id, i, im.source, im.hash, im.webp, im.width, im.height); err != nil {
			return err
		}
	}
	return nil
}
