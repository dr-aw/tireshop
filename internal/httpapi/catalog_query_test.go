package httpapi

import (
	"net/url"
	"strings"
	"testing"
)

func TestCatalogQueryRejectsInvalidFilters(t *testing.T) {
	for _, query := range []string{"kind=truck", "limit=101", "offset=-1", "brand=a&brand=b", "unknown=x", "sort=review_notes", "direction=sideways", "price_min=10&price_max=9", "tread_min=101", "diameter=NaN", "diameter=Inf", "diameter=0", "production_year=2020.5", "kind=tyre&pcd=6x222", "kind=wheel&tread_min=10", "visibility=hidden", "price_min=1.5"} {
		t.Run(query, func(t *testing.T) {
			values, _ := url.ParseQuery(query)
			if _, err := parseCatalogQuery(values, false); err == nil {
				t.Fatal("accepted invalid filters")
			}
		})
	}
}
func TestCatalogQueryBindsInput(t *testing.T) {
	values := url.Values{"q": {"50%_'; DROP TABLE catalog.products; --"}, "brand": {"'; SELECT 1; --"}, "sort": {"unit_price_rub"}, "direction": {"desc"}}
	q, err := parseCatalogQuery(values, false)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(q.Where, "DROP") || strings.Contains(q.Where, "SELECT") || !strings.Contains(q.Where, "p.is_available") {
		t.Fatal(q.Where)
	}
	if q.Order != "p.unit_price_rub desc NULLS LAST, p.product_id ASC" {
		t.Fatal(q.Order)
	}
	if q.Args[0] != `%50\%\_'; DROP TABLE catalog.products; --%` {
		t.Fatal(q.Args[0])
	}
}

func TestCatalogQueryBatteryFilters(t *testing.T) {
	for _, query := range []string{
		"kind=battery&capacity_ah=0", "kind=battery&capacity_ah=60.5", "kind=battery&starting_current_a=10001",
		"kind=battery&starting_current_a=1e3", "kind=battery&polarity=unknown", "kind=battery&diameter=16",
		"kind=battery&radius=16", "kind=battery&rim_diameter=16", "kind=battery&tyre_size=205R16",
		"kind=battery&tread_min=10", "kind=battery&width=7", "kind=wheel&capacity_ah=70",
		"kind=tyre&case_size=L2", "capacity_ah=70",
	} {
		t.Run(query, func(t *testing.T) {
			values, err := url.ParseQuery(query)
			if err != nil {
				t.Fatal(err)
			}
			for _, admin := range []bool{false, true} {
				if _, err := parseCatalogQuery(values, admin); err == nil {
					t.Errorf("accepted invalid filters (admin = %v)", admin)
				}
			}
		})
	}
	if _, _, err := selectionQuery(url.Values{"kind": {"battery"}}); err == nil {
		t.Fatal("allowed battery diameter selection")
	}
}
