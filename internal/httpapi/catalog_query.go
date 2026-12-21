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

type filterFormat int

const (
	textFilter filterFormat = iota
	decimalFilter
	batteryRatingFilter
	batteryPolarityFilter
	tyreWidthFilter
)

// Only these catalog-owned columns may be used in public filters or facets.
var catalogFilterFields = []struct {
	name, kind string
	format     filterFormat
}{
	{"brand", "", textFilter},
	{"model", "", textFilter},
	{"condition", "", textFilter},
	{"production_year", "", decimalFilter},
	{"diameter", "", decimalFilter},
	{"size", catalogdata.KindTyre, textFilter},
	{"season", catalogdata.KindTyre, textFilter},
	{"load_index", catalogdata.KindTyre, textFilter},
	{"speed_index", catalogdata.KindTyre, textFilter},
	{"tyre_width", catalogdata.KindTyre, tyreWidthFilter},
	{"aspect_ratio", catalogdata.KindTyre, decimalFilter},
	{"rim_diameter", catalogdata.KindTyre, decimalFilter},
	{"width", catalogdata.KindWheel, decimalFilter},
	{"wheel_offset", catalogdata.KindWheel, decimalFilter},
	{"pcd", catalogdata.KindWheel, textFilter},
	{"wheel_type", catalogdata.KindWheel, textFilter},
	{"center_bore", catalogdata.KindWheel, decimalFilter},
	{"capacity_ah", catalogdata.KindBattery, batteryRatingFilter},
	{"starting_current_a", catalogdata.KindBattery, batteryRatingFilter},
	{"polarity", catalogdata.KindBattery, batteryPolarityFilter},
	{"case_size", catalogdata.KindBattery, textFilter},
	{"battery_type", catalogdata.KindBattery, textFilter},
	{"country", catalogdata.KindBattery, textFilter},
}

var diameterSpecsTables = map[string]string{
	catalogdata.KindTyre:  "catalog.tyre_specs",
	catalogdata.KindWheel: "catalog.wheel_specs",
}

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
		allowed[f.name] = true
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
	if kind != "" && !catalogdata.ValidKind(kind) {
		return invalid()
	}
	if kind != "" {
		add("p.kind=$%d", kind)
	}
	// Match stored indexed dimensions, without applying functions to their columns.
	if values.Get("radius") != "" || values.Get("diameter") != "" || values.Get("tyre_size") != "" {
		table := diameterSpecsTables[kind]
		if table == "" || (values.Get("tyre_size") != "" && kind != catalogdata.KindTyre) {
			return invalid()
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
	if kind != catalogdata.KindTyre && (values.Get("tread_min") != "" || values.Get("tread_max") != "") {
		return invalid()
	}
	search := strings.TrimSpace(values.Get("q"))
	if utf8.RuneCountInString(search) > 200 {
		return invalid()
	}
	if search != "" {
		// Search is a literal substring, not a user-supplied LIKE pattern.
		search = strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(search)
		add(`(CASE WHEN p.kind='battery' THEN concat_ws(' ', p.name, nullif(p.sku,''), nullif(p.brand,''), nullif(p.model,''),
 p.capacity_ah, p.starting_current_a, nullif(p.polarity,''), nullif(p.case_size,''), nullif(p.battery_type,''), nullif(p.country,''))
 ELSE p.name || ' ' || coalesce(p.sku,'') || ' ' || coalesce(p.size,'') END) ILIKE $%d`, "%"+search+"%")
	}
	for _, filter := range catalogFilterFields {
		field := filter.name
		if field == "diameter" {
			continue
		}
		value := values.Get(field)
		if value == "" {
			continue
		}
		if utf8.RuneCountInString(value) > 200 || (filter.kind != "" && filter.kind != kind) {
			return invalid()
		}
		condition := "p." + field + "=$%d"
		switch filter.format {
		case tyreWidthFilter:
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
		case decimalFilter:
			n, e := strconv.ParseFloat(value, 64)
			if e != nil || math.IsNaN(n) || math.IsInf(n, 0) || math.Abs(n) > 10000 {
				return invalid()
			}
			if field == "production_year" && (n < 1900 || n > 2200 || n != math.Trunc(n)) {
				return invalid()
			}
			if (field == "width" || field == "center_bore" || field == "rim_diameter" || field == "aspect_ratio") && n <= 0 {
				return invalid()
			}
			if field == "aspect_ratio" && n > 100 {
				return invalid()
			}
			add(condition, n)
		case batteryRatingFilter:
			n, err := strconv.Atoi(value)
			if err != nil || n < 1 || n > catalogdata.MaxBatteryRating {
				return invalid()
			}
			add(condition, n)
		case batteryPolarityFilter:
			if !catalogdata.ValidBatteryPolarity(value) {
				return invalid()
			}
			add(condition, value)
		default:
			add(condition, value)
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
	for _, field := range catalogFilterFields {
		if field.format == batteryRatingFilter && field.kind == kind {
			sorts[field.name] = true
		}
	}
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
		kind := r.URL.Query().Get("kind")
		columns := make([]string, 0, len(catalogFilterFields))
		for _, filter := range catalogFilterFields {
			field := filter.name
			if (filter.kind != "" && filter.kind != kind) || (field == "diameter" && kind != "" && diameterSpecsTables[kind] == "") {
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
			sets[f.name] = map[string]bool{}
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
			for field, value := range details {
				if value == nil {
					continue
				}
				s := fmt.Sprint(value)
				if strings.TrimSpace(s) != "" {
					sets[field][s] = true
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
	for _, field := range catalogFilterFields {
		options := []string{}
		for v := range sets[field.name] {
			options = append(options, v)
		}
		sort.Slice(options, func(i, j int) bool {
			if field.format == decimalFilter || field.format == batteryRatingFilter {
				a, _ := strconv.ParseFloat(options[i], 64)
				b, _ := strconv.ParseFloat(options[j], 64)
				return a < b
			}
			return options[i] < options[j]
		})
		result[field.name] = options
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
