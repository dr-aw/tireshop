package catalogdata

import (
	"encoding/json/v2"
	"testing"
)

func TestDetailsRejectWrongSubtype(t *testing.T) {
	for _, d := range []Details{{Kind: "tyre", PCD: "10x335", UnitsPerSale: 1}, {Kind: "wheel", Season: "summer", UnitsPerSale: 1}} {
		if d.Validate() == nil {
			t.Fatal("incompatible properties accepted")
		}
	}
}

func TestBatteryDetails(t *testing.T) {
	for _, tt := range []struct {
		name, details string
		valid         bool
	}{
		{"defaults", `{"kind":"battery","units_per_sale":1}`, true},
		{"ratings and shared fields", `{"kind":"battery","units_per_sale":1,"capacity_ah":1,"starting_current_a":10000,"polarity":"Прямая","brand":"A","model":"B","condition":"new","case_size":"L2","battery_type":"AGM","country":"Россия"}`, true},
		{"nullable ratings and reverse polarity", `{"kind":"battery","units_per_sale":1,"capacity_ah":null,"starting_current_a":null,"polarity":"Обратная"}`, true},
		{"bundle", `{"kind":"battery","units_per_sale":2}`, false},
		{"zero capacity", `{"kind":"battery","units_per_sale":1,"capacity_ah":0}`, false},
		{"negative current", `{"kind":"battery","units_per_sale":1,"starting_current_a":-1}`, false},
		{"excess current", `{"kind":"battery","units_per_sale":1,"starting_current_a":10001}`, false},
		{"fractional rating", `{"kind":"battery","units_per_sale":1,"capacity_ah":60.5}`, false},
		{"string rating", `{"kind":"battery","units_per_sale":1,"starting_current_a":"600"}`, false},
		{"unknown polarity", `{"kind":"battery","units_per_sale":1,"polarity":"прямая"}`, false},
		{"tyre size on battery", `{"kind":"battery","units_per_sale":1,"size":"205R16"}`, false},
		{"generated tyre field on battery", `{"kind":"battery","units_per_sale":1,"rim_diameter":16}`, false},
		{"wheel diameter on battery", `{"kind":"battery","units_per_sale":1,"diameter":16}`, false},
		{"capacity on tyre", `{"kind":"tyre","units_per_sale":1,"capacity_ah":60}`, false},
		{"country on wheel", `{"kind":"wheel","units_per_sale":1,"country":"Россия"}`, false},
		{"wheel marking", `{"kind":"wheel","units_per_sale":1,"size":"R16"}`, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var details Details
			err := json.Unmarshal([]byte(tt.details), &details)
			if err == nil {
				err = details.Validate()
			}
			if (err == nil) != tt.valid {
				t.Fatalf("validation error = %v, valid = %v", err, tt.valid)
			}
		})
	}
}

func TestMaterialHTML(t *testing.T) {
	for _, input := range []string{"старое описание\nстрока 2", "<h2>Шины</h2><center><b>Текст</b></center>", `<img src="/media/wheel.webp" alt="Диск">`, `<img src="https://images.example.org/wheel.webp?size=640&amp;v=2" alt="Диск">`} {
		if err := ValidateHTML(input); err != nil {
			t.Fatal(err)
		}
	}
	for _, input := range []string{`<img src="/media/wheel.webp" onerror="test">`, `<img src="http://images.example.org/wheel.webp">`, `<img src="https://user@example.org/wheel.webp">`, `<a href="javascript:test">x</a>`, "<script>x</script>"} {
		if ValidateHTML(input) == nil {
			t.Fatal("accepted unsupported HTML")
		}
	}
}

func TestMaterialTable(t *testing.T) {
	if err := ValidateHTML(`<table><thead><tr><th colspan="2">Шины</th></tr></thead><tbody><tr><td rowspan="2"><p>R16</p></td><td>2</td></tr><tr><td>3</td></tr></tbody></table>`); err != nil {
		t.Fatal(err)
	}
	for _, html := range []string{`<td rowspan="0">`, `<th colspan="101">`, `<td colspan="1.5">`, `<tr rowspan="2">`, `<table style="width:100%">`, `<td onclick="test">`} {
		if ValidateHTML(html) == nil {
			t.Errorf("accepted invalid table markup %s", html)
		}
	}
}
