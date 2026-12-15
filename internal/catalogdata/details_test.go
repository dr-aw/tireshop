package catalogdata

import "testing"

func TestDetailsRejectWrongSubtype(t *testing.T) {
	for _, d := range []Details{{Kind: "tyre", PCD: "10x335", UnitsPerSale: 1}, {Kind: "wheel", Season: "summer", UnitsPerSale: 1}} {
		if d.Validate() == nil {
			t.Fatal("incompatible properties accepted")
		}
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
