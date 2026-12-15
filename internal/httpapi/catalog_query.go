package httpapi

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"

	"tireshop/internal/catalogdata"
	"tireshop/internal/httpcommon"
	"tireshop/internal/httpdberror"
)

// Only these catalog-owned columns may be used in public filters or facets.
var catalogFilterFields = []string{"brand", "model", "size", "condition", "production_year", "diameter", "width", "season", "load_index", "speed_index", "wheel_offset", "pcd", "wheel_type", "center_bore", "tyre_width", "aspect_ratio", "rim_diameter"}
var numericCatalogFilters = map[string]bool{"production_year": true, "diameter": true, "width": true, "wheel_offset": true, "center_bore": true, "aspect_ratio": true, "rim_diameter": true}
var tyreFilters = map[string]bool{"size": true, "tyre_width": true, "aspect_ratio": true, "rim_diameter": true, "season": true, "load_index": true, "speed_index": true, "tread_min": true, "tread_max": true}
var wheelFilters = map[string]bool{"width": true, "wheel_offset": true, "pcd": true, "wheel_type": true, "center_bore": true}

// Keep the public default identical to the build-time snapshot ordering.
const catalogOrderSource = "catalog.product_details p LEFT JOIN catalog.storefront_pins pin USING(product_id)"
const publicCatalogOrder = "pin.position ASC NULLS LAST, EXISTS (SELECT 1 FROM catalog.product_images photo WHERE photo.product_id=p.product_id) DESC, p.product_id ASC"

type catalogQuery struct {
	Where, Order  string
	Args          []any
	Limit, Offset int
}

func parseCatalogQuery(values url.Values, admin bool) (catalogQuery, error) {
	q := catalogQuery{Where: "TRUE", Order: "p.product_id ASC", Limit: 24}
	if admin {
		q.Limit = 50
	} else {
		q.Where = "p.is_available"
		q.Order = publicCatalogOrder
	}
	invalid := func() (catalogQuery, error) {
		return q, fmt.Errorf("Проверьте параметры фильтров и страницы")
	}
	allowed := map[string]bool{"q": true, "kind": true, "sort": true, "direction": true, "limit": true, "offset": true, "price_min": true, "price_max": true, "tread_min": true, "tread_max": true, "in_stock": true, "radius": true, "tyre_size": true}
	for _, f := range catalogFilterFields {
		allowed[f] = true
	}
	if admin {
		allowed["visibility"] = true
		allowed["without_photo"] = true
		allowed["stock_min"] = true
		allowed["stock_max"] = true
	}
	for key, vals := range values {
		if !allowed[key] || len(vals) != 1 {
			return invalid()
		}
	}
	for key, target := range map[string]*int{"limit": &q.Limit, "offset": &q.Offset} {
		if s := values.Get(key); s != "" {
			n, e := strconv.Atoi(s)
			if e != nil {
				return invalid()
			}
			*target = n
		}
	}
	if q.Limit < 1 || q.Limit > 100 || q.Offset < 0 || q.Offset > 100000 {
		return invalid()
	}
	add := func(sql string, value any) {
		q.Args = append(q.Args, value)
		q.Where += " AND " + fmt.Sprintf(sql, len(q.Args))
	}
	kind := values.Get("kind")
	if kind != "" && kind != "tyre" && kind != "wheel" {
		return invalid()
	}
	if kind != "" {
		add("p.kind=$%d", kind)
	}
	// Match stored indexed dimensions, without applying functions to their columns.
	if values.Get("radius") != "" || values.Get("diameter") != "" || values.Get("tyre_size") != "" {
		if kind == "" || (values.Get("tyre_size") != "" && kind != "tyre") {
			return invalid()
		}
		table := "catalog.tyre_specs"
		if kind == "wheel" {
			table = "catalog.wheel_specs"
		}
		conditions := []string{}
		for _, key := range []string{"radius", "diameter"} {
			if radius := values.Get(key); radius != "" {
				n, err := strconv.ParseFloat(radius, 64)
				if err != nil || math.IsNaN(n) || math.IsInf(n, 0) || n <= 0 || n > 10000 {
					return invalid()
				}
				q.Args = append(q.Args, radius)
				conditions = append(conditions, fmt.Sprintf("diameter=$%d", len(q.Args)))
			}
		}
		if size := values.Get("tyre_size"); size != "" {
			if utf8.RuneCountInString(size) > 200 {
				return invalid()
			}
			q.Args = append(q.Args, size)
			conditions = append(conditions, fmt.Sprintf("size_key=catalog.tyre_size_key_v1($%d)", len(q.Args)))
		}
		q.Where += " AND p.product_id IN (SELECT product_id FROM " + table + " WHERE " + strings.Join(conditions, " AND ") + ")"
	}
	for key := range values {
		if values.Get(key) != "" && ((kind != "wheel" && wheelFilters[key]) || (kind != "tyre" && tyreFilters[key])) {
			return invalid()
		}
	}
	search := strings.TrimSpace(values.Get("q"))
	if utf8.RuneCountInString(search) > 200 {
		return invalid()
	}
	if search != "" {
		// Search is a literal substring, not a user-supplied LIKE pattern.
		search = strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(search)
		add("(p.name || ' ' || coalesce(p.sku,'') || ' ' || coalesce(p.size,'')) ILIKE $%d", "%"+search+"%")
	}
	for _, field := range catalogFilterFields {
		if field == "diameter" {
			continue
		}
		value := values.Get(field)
		if value == "" {
			continue
		}
		if utf8.RuneCountInString(value) > 200 {
			return invalid()
		}
		if field == "tyre_width" {
			parts := strings.Fields(value)
			if len(parts) != 2 || (parts[1] != "mm" && parts[1] != "in") {
				return invalid()
			}
			n, e := strconv.ParseFloat(parts[0], 64)
			if e != nil || math.IsNaN(n) || math.IsInf(n, 0) || n <= 0 || n > 10000 {
				return invalid()
			}
			add("p.tyre_width=$%d", n)
			add("p.tyre_width_unit=$%d", parts[1])
			continue
		}
		if numericCatalogFilters[field] {
			n, e := strconv.ParseFloat(value, 64)
			if e != nil || math.IsNaN(n) || math.IsInf(n, 0) || math.Abs(n) > 10000 {
				return invalid()
			}
			if field == "production_year" && (n < 1900 || n > 2200 || n != math.Trunc(n)) {
				return invalid()
			}
			if (field == "width" || field == "diameter" || field == "center_bore" || field == "rim_diameter" || field == "aspect_ratio") && n <= 0 {
				return invalid()
			}
			if field == "aspect_ratio" && n > 100 {
				return invalid()
			}
			add("p."+field+"=$%d", n)
		} else {
			add("p."+field+"=$%d", value)
		}
	}
	for _, rangeField := range []struct {
		Key, Column string
		Max         float64
		Integer     bool
	}{{"price", "unit_price_rub", 1000000000, true}, {"tread", "tread_percent", 100, false}, {"stock", "stock", 1000000000, true}} {
		if rangeField.Key == "stock" && !admin {
			continue
		}
		bounds := map[string]float64{}
		for _, suffix := range []string{"min", "max"} {
			value := values.Get(rangeField.Key + "_" + suffix)
			if value == "" {
				continue
			}
			n, e := strconv.ParseFloat(value, 64)
			if e != nil || math.IsNaN(n) || math.IsInf(n, 0) || n < 0 || n > rangeField.Max || (rangeField.Integer && n != math.Trunc(n)) {
				return invalid()
			}
			bounds[suffix] = n
			op := ">="
			if suffix == "max" {
				op = "<="
			}
			if rangeField.Integer {
				add("p."+rangeField.Column+op+"$%d", int64(n))
			} else {
				add("p."+rangeField.Column+op+"$%d", n)
			}
		}
		lo, lok := bounds["min"]
		hi, hok := bounds["max"]
		if lok && hok && lo > hi {
			return invalid()
		}
	}
	stock := values.Get("in_stock")
	if stock != "" && stock != "true" {
		return invalid()
	}
	if !admin || stock == "true" {
		q.Where += " AND p.stock>0"
	}
	if admin {
		if photo := values.Get("without_photo"); photo != "" {
			if photo != "true" {
				return invalid()
			}
			q.Where += " AND NOT EXISTS (SELECT 1 FROM catalog.product_images i WHERE i.product_id=p.product_id)"
		}
		switch values.Get("visibility") {
		case "":
		case "visible":
			q.Where += " AND p.is_available"
		case "hidden":
			q.Where += " AND NOT p.is_available"
		default:
			return invalid()
		}
	}
	sort := values.Get("sort")
	direction := values.Get("direction")
	if direction != "" && direction != "asc" && direction != "desc" {
		return invalid()
	}
	sorts := map[string]bool{"name": true, "unit_price_rub": true, "brand": true}
	if admin {
		sorts["stock"] = true
		sorts["is_available"] = true
		for _, f := range catalogdata.Fields {
			sorts[f] = true
		}
	}
	if sort != "" {
		if !sorts[sort] {
			return invalid()
		}
		if direction == "" {
			direction = "asc"
		}
		q.Order = "p." + sort + " " + direction + " NULLS LAST, p.product_id ASC"
	}
	return q, nil
}

// Facets share the same visibility scope as their corresponding list endpoint.
// They deliberately depend only on kind, so zero matches never trap a filter.
func catalogFacets(pool *pgxpool.Pool, admin bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		for key := range r.URL.Query() {
			if key != "kind" {
				httpcommon.Fail(w, 400, "validation_error", "Некорректные параметры справочника")
				return
			}
		}
		q, err := parseCatalogQuery(r.URL.Query(), admin)
		if err != nil {
			httpcommon.Fail(w, 400, "validation_error", err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		columns := make([]string, 0, len(catalogFilterFields))
		for _, field := range catalogFilterFields {
			if (tyreFilters[field] && r.URL.Query().Get("kind") != "tyre") || (wheelFilters[field] && r.URL.Query().Get("kind") != "wheel") {
				continue
			}
			expression := "p." + field
			if field == "tyre_width" {
				expression = "p.tyre_width::text || ' ' || p.tyre_width_unit"
			}
			columns = append(columns, "'"+field+"',"+expression)
		}
		rows, err := pool.Query(ctx, "SELECT jsonb_build_object("+strings.Join(columns, ",")+") FROM catalog.product_details p WHERE "+q.Where, q.Args...)
		if err != nil {
			httpdberror.Write(w, err)
			return
		}
		defer rows.Close()
		sets := map[string]map[string]bool{}
		for _, f := range catalogFilterFields {
			sets[f] = map[string]bool{}
		}
		for rows.Next() {
			var raw []byte
			if err = rows.Scan(&raw); err != nil {
				httpdberror.Write(w, err)
				return
			}
			var details map[string]any
			if err = json.Unmarshal(raw, &details); err != nil {
				httpdberror.Write(w, err)
				return
			}
			for _, f := range catalogFilterFields {
				v := details[f]
				if v != nil {
					s := fmt.Sprint(v)
					if strings.TrimSpace(s) != "" {
						sets[f][s] = true
					}
				}
			}
		}
		if rows.Err() != nil {
			httpdberror.Write(w, rows.Err())
			return
		}
		httpcommon.WriteJSON(w, 200, map[string]any{"options": sortedFacets(sets)})
	}
}

func sortedFacets(sets map[string]map[string]bool) map[string][]string {
	result := map[string][]string{}
	for field, values := range sets {
		options := []string{}
		for v := range values {
			options = append(options, v)
		}
		sort.Slice(options, func(i, j int) bool {
			if numericCatalogFilters[field] {
				a, _ := strconv.ParseFloat(options[i], 64)
				b, _ := strconv.ParseFloat(options[j], 64)
				return a < b
			}
			return options[i] < options[j]
		})
		result[field] = options
	}
	return result
}

// Materialize only the page IDs before constructing JSON details and reading photos.
// Applying the same order again to the small page preserves the public contract.
func publicCatalogPageQuery(q catalogQuery) (string, []any) {
	args := append(append([]any(nil), q.Args...), q.Limit, q.Offset)
	sql := "WITH selected AS MATERIALIZED (SELECT p.product_id FROM " + catalogOrderSource + " WHERE " + q.Where +
		" ORDER BY " + q.Order + fmt.Sprintf(" LIMIT $%d OFFSET $%d", len(args)-1, len(args)) +
		") SELECT " + productColumns + " FROM " + catalogOrderSource + " JOIN selected USING(product_id) ORDER BY " + q.Order
	return sql, args
}
