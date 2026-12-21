package httpapi

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"tireshop/internal/exchangecontract"
)

func exchangeProjection(kind string) string {
	product, specs := exchangecontract.Columns(kind)
	var fields []string
	for _, col := range append(product, specs...) {
		fields = append(fields, "'"+col.Header+"'", "coalesce(p."+col.Projection+"::text,'')")
	}
	return "jsonb_build_object(" + strings.Join(fields, ",") + ")"
}

type exchangeQueryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func exchangeSnapshot(ctx context.Context, db exchangeQueryer, kind string) ([]exchangecontract.Product, error) {
	rows, err := db.Query(ctx, `SELECT p.product_id::text,p.kind,p.version,p.is_available,
 CASE p.kind WHEN 'tyre' THEN `+exchangeProjection("tyre")+` WHEN 'wheel' THEN `+exchangeProjection("wheel")+` END
 FROM catalog.product_details p
 LEFT JOIN catalog.source_rows src ON src.product_id=p.product_id
 WHERE p.kind IN ('tyre','wheel') AND ($1='' OR p.kind=$1)
 ORDER BY p.kind,src.row_number NULLS LAST,p.sku,p.product_id`, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	products := []exchangecontract.Product{}
	for rows.Next() {
		var product exchangecontract.Product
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

func exchangeAssignments(columns []exchangecontract.Column) (names, params, assignments []string) {
	for i, col := range columns {
		param := fmt.Sprintf("$%d::text::%s", i+2, col.SQLType)
		names = append(names, col.Column)
		params = append(params, param)
		assignments = append(assignments, col.Column+"="+param)
	}
	return
}

func saveExchangeRow(ctx context.Context, tx pgx.Tx, kind string, previous exchangecontract.Product, action exchangecontract.Action) error {
	productCols, specCols := exchangecontract.Columns(kind)
	sku := strings.TrimSpace(action.Values["Артикул"])
	if (action.Type == "add" && action.ID != "") || (action.Type == "update" && sku != strings.TrimSpace(previous.Values["Артикул"])) {
		return exchangecontract.ValidationError("Проверьте артикул и идентификатор товара")
	}
	productValues, err := exchangecontract.Values(productCols, action.Values)
	if err != nil {
		return err
	}
	specValues, err := exchangecontract.Values(specCols, action.Values)
	if err != nil {
		return err
	}
	if previous.ID != "" && kind == "wheel" && exchangecontract.ComparableField("Количество дисков в комплекте", action.Values["Количество дисков в комплекте"]) != exchangecontract.ComparableField("Количество дисков в комплекте", previous.Values["Количество дисков в комплекте"]) {
		return exchangecontract.ValidationError("Количество дисков в комплекте существующего товара зафиксировано")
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
		visibility := ""
		if exchangecontract.HasStock(kind, action.Values) {
			visibility = "is_available=true,"
		}
		_, err = tx.Exec(ctx, "UPDATE catalog.products SET "+visibility+"version=version+1,"+strings.Join(assignments, ",")+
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
