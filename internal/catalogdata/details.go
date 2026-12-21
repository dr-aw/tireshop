// Package catalogdata defines the catalog-owned product attributes.
package catalogdata

import (
	"encoding/json/v2"
	"fmt"
	"slices"
	"strings"
)

const (
	KindTyre         = "tyre"
	KindWheel        = "wheel"
	KindBattery      = "battery"
	MaxBatteryRating = 10000
)

var productKinds = []string{KindTyre, KindWheel, KindBattery}

func ValidKind(kind string) bool { return slices.Contains(productKinds, kind) }

func ValidBatteryPolarity(polarity string) bool {
	return polarity == "" || polarity == "Прямая" || polarity == "Обратная"
}

type Details struct {
	TyreWidth        *float64 `json:"tyre_width"`
	TyreWidthUnit    string   `json:"tyre_width_unit"`
	AspectRatio      *float64 `json:"aspect_ratio"`
	RimDiameter      *float64 `json:"rim_diameter"`
	SKU              string   `json:"sku"`
	Kind             string   `json:"kind"`
	Description      string   `json:"description"`
	Brand            string   `json:"brand"`
	Model            string   `json:"model"`
	ProductionYear   *int     `json:"production_year"`
	Size             string   `json:"size"`
	Season           string   `json:"season"`
	TreadPercent     *float64 `json:"tread_percent"`
	LoadIndex        string   `json:"load_index"`
	SpeedIndex       string   `json:"speed_index"`
	Location         string   `json:"location"`
	Condition        string   `json:"condition"`
	Diameter         *float64 `json:"diameter"`
	Width            *float64 `json:"width"`
	WheelOffset      *float64 `json:"wheel_offset"`
	PCD              string   `json:"pcd"`
	WheelType        string   `json:"wheel_type"`
	CenterBore       *float64 `json:"center_bore"`
	UnitsPerSale     int      `json:"units_per_sale"`
	ReviewNotes      string   `json:"review_notes"`
	CapacityAh       *int     `json:"capacity_ah"`
	StartingCurrentA *int     `json:"starting_current_a"`
	Polarity         string   `json:"polarity"`
	CaseSize         string   `json:"case_size"`
	BatteryType      string   `json:"battery_type"`
	Country          string   `json:"country"`
}

var Fields = []string{"tyre_width", "tyre_width_unit", "aspect_ratio", "rim_diameter", "sku", "kind", "description", "brand", "model", "production_year", "size", "season", "tread_percent", "load_index", "speed_index", "location", "condition", "diameter", "width", "wheel_offset", "pcd", "wheel_type", "center_bore", "units_per_sale", "review_notes", "capacity_ah", "starting_current_a", "polarity", "case_size", "battery_type", "country"}

// SQL contains only hardcoded field names, never user input.
func Select(alias string) string {
	parts := []string{}
	for _, field := range Fields {
		expression := alias + "." + field
		if field == "diameter" {
			expression = "CASE WHEN " + alias + ".kind='wheel' THEN " + expression + " END"
		}
		parts = append(parts, "'"+field+"',"+expression)
	}
	return "jsonb_build_object(" + strings.Join(parts, ",") + ")"
}
func (d Details) Validate() error {
	if err := ValidateHTML(d.Description); err != nil {
		return err
	}
	if !ValidKind(d.Kind) {
		return fmt.Errorf("invalid kind")
	}
	for _, subtype := range []struct {
		kind    string
		present bool
	}{
		{KindTyre, d.Season != "" || d.TreadPercent != nil || d.LoadIndex != "" || d.SpeedIndex != "" ||
			d.TyreWidth != nil || d.TyreWidthUnit != "" || d.AspectRatio != nil || d.RimDiameter != nil},
		{KindWheel, d.Diameter != nil || d.Width != nil || d.WheelOffset != nil || d.PCD != "" || d.WheelType != "" || d.CenterBore != nil},
		{KindBattery, d.CapacityAh != nil || d.StartingCurrentA != nil || d.Polarity != "" || d.CaseSize != "" || d.BatteryType != "" || d.Country != ""},
	} {
		if d.Kind != subtype.kind && subtype.present {
			return fmt.Errorf("%s attributes on %s", subtype.kind, d.Kind)
		}
	}
	if d.Size != "" && d.Kind != KindTyre && d.Kind != KindWheel {
		return fmt.Errorf("size or marking on %s", d.Kind)
	}
	if d.UnitsPerSale < 1 || d.UnitsPerSale > 100 || (d.Kind == KindBattery && d.UnitsPerSale != 1) {
		return fmt.Errorf("invalid sale unit")
	}
	for _, rating := range []*int{d.CapacityAh, d.StartingCurrentA} {
		if rating != nil && (*rating < 1 || *rating > MaxBatteryRating) {
			return fmt.Errorf("invalid battery rating")
		}
	}
	if !ValidBatteryPolarity(d.Polarity) {
		return fmt.Errorf("invalid battery polarity")
	}
	if d.ProductionYear != nil && (*d.ProductionYear < 1900 || *d.ProductionYear > 2200) {
		return fmt.Errorf("invalid year")
	}
	if d.TreadPercent != nil && (*d.TreadPercent < 0 || *d.TreadPercent > 100) {
		return fmt.Errorf("invalid tread")
	}
	for _, v := range []*float64{d.Diameter, d.Width, d.CenterBore} {
		if v != nil && (*v <= 0 || *v > 10000) {
			return fmt.Errorf("invalid dimension")
		}
	}
	b, err := json.Marshal(d)
	if err != nil || len(b) > 24000 {
		return fmt.Errorf("attributes too large")
	}
	if len(d.SKU) > 80 {
		return fmt.Errorf("sku too long")
	}
	return nil
}
func (d Details) UnitLabel() string {
	if d.UnitsPerSale > 1 {
		return fmt.Sprintf("комплект (%d шт.)", d.UnitsPerSale)
	}
	return "шт."
}

type Image struct {
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}
