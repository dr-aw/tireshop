//go:build integration

package httpapi

import (
	"bytes"
	"context"
	"encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"tireshop/internal/exchangecontract"
	"tireshop/internal/httpcommon"
)

func TestCatalogExchange(t *testing.T) {
	pool, _ := apiPools(t)
	ctx := t.Context()
	session := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if cookie, err := r.Cookie(httpcommon.SessionCookie); err != nil || cookie.Value != "synthetic-session" {
			w.WriteHeader(401)
			return
		}
		httpcommon.WriteJSON(w, 200, httpcommon.Session{Username: "tester", Role: "admin"})
	}))
	defer session.Close()
	tokenFile := filepath.Join(t.TempDir(), "exchange-token")
	if err := os.WriteFile(tokenFile, []byte("synthetic-test-token\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("EXCHANGE_TOKEN_FILE", tokenFile)
	mux := http.NewServeMux()
	const origin = "https://exchange.example"
	catalogAdmin(mux, pool, session.URL, []string{origin}, nil)
	request := func(method, endpoint string, command exchangecontract.Command, token, cookie, from string) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(command)
		if err != nil {
			t.Error(err)
		}
		r := httptest.NewRequest(method, "/internal/exchange/"+endpoint, bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Exchange-Token", token)
		r.Header.Set("Origin", from)
		r.Header.Set("X-Admin-Request", "1")
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: httpcommon.SessionCookie, Value: cookie})
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	const token = "synthetic-test-token"
	const cookie = "synthetic-session"
	post := func(command exchangecontract.Command) *httptest.ResponseRecorder {
		return request("POST", "apply", command, token, cookie, origin)
	}
	requireCode := func(w *httptest.ResponseRecorder, want int) {
		t.Helper()
		if w.Code != want {
			t.Fatalf("response %d, want %d: %s", w.Code, want, w.Body)
		}
	}
	requireCode(request("GET", "snapshot", exchangecontract.Command{}, "", cookie, origin), 403)
	requireCode(request("GET", "snapshot", exchangecontract.Command{}, token, "", origin), 401)
	requireCode(request("POST", "apply", exchangecontract.Command{}, token, cookie, "https://wrong.example"), 403)
	const batteryID = "c90f8554-242f-4e67-a8d5-8918c4e23200"
	const batterySKU = "EXCHANGE-BATTERY"
	snapshot := func() ([]exchangecontract.Product, map[string]int64) {
		t.Helper()
		w := request("GET", "snapshot", exchangecontract.Command{}, token, cookie, origin)
		requireCode(w, 200)
		var out struct {
			Products []exchangecontract.Product `json:"products"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		expected := map[string]int64{}
		for _, p := range out.Products {
			if p.Kind == "wheel" {
				expected[p.ID] = p.Version
			}
		}
		return out.Products, expected
	}

	if _, err := pool.Exec(ctx, `INSERT INTO catalog.products(product_id,name,sku,kind,unit_price_rub,stock)
 VALUES($1,'Synthetic exchange fixture',$2,'wheel',800,3)`, batteryID, batterySKU); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := pool.Exec(context.Background(), `DELETE FROM catalog.products WHERE product_id=$1`, batteryID); err != nil {
			t.Error(err)
		}
	})
	_, beforeMove := snapshot()
	if beforeMove[batteryID] < 1 {
		t.Fatal("wheel before category change is missing from the exchange snapshot")
	}
	if _, err := pool.Exec(ctx, `UPDATE catalog.products SET kind='battery' WHERE product_id=$1`, batteryID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO catalog.battery_specs(product_id,capacity_ah) VALUES($1,75)`, batteryID); err != nil {
		t.Fatal(err)
	}
	var batteryVersion int64
	if err := pool.QueryRow(ctx, `SELECT version FROM catalog.products WHERE product_id=$1`, batteryID).Scan(&batteryVersion); err != nil {
		t.Fatal(err)
	}
	products, expected := snapshot()
	for _, p := range products {
		if p.ID == batteryID || (p.Kind != "tyre" && p.Kind != "wheel") {
			t.Fatalf("unexpected product in exchange snapshot: %+v", p)
		}
	}
	blocked := exchangecontract.Command{ID: "c90f8554-242f-4e67-a8d5-8918c4e23201", Kind: "wheel", Expected: beforeMove,
		Actions: []exchangecontract.Action{{Type: "disable", ID: batteryID}}}
	requireCode(post(blocked), 409)
	blocked.Expected = expected
	requireCode(post(blocked), 422)
	blocked.Actions[0].Type = "update"
	requireCode(post(blocked), 422)
	blocked.Kind = "battery"
	requireCode(post(blocked), 422)

	const sku = "EXCHANGE-0001"
	const first = "c90f8554-242f-4e67-a8d5-8918c4e23301"
	row := map[string]string{
		"Артикул": sku, "Название": "Synthetic wheel set", "Описание": "<h2>Шины</h2>\n<center><b>Описание</b></center>", "Место": "",
		"Количество дисков в комплекте": "4", "Количество комплектов": "0", "Состояние": "used", "Цена(Руб)": "1200",
		"Диаметр": "17", "Ширина": "7,50", "Вылет": "-12", "Сверловка": "5х100", "Тип": "литой", "Диаметр ЦО(Dia)": "", "Фото": "",
	}
	command := exchangecontract.Command{ID: first, Kind: "wheel", Expected: expected, Actions: []exchangecontract.Action{{Type: "add", Values: row}}}
	row["Артикул"] = batterySKU
	requireCode(post(command), 409)
	row["Артикул"] = sku
	requireCode(post(command), 200)
	requireCode(post(command), 200)
	var version int64
	var capacity int
	var available bool
	if err := pool.QueryRow(ctx, `SELECT version,capacity_ah,is_available FROM catalog.product_details WHERE product_id=$1`, batteryID).Scan(&version, &capacity, &available); err != nil || version != batteryVersion || capacity != 75 || !available {
		t.Fatalf("exchange affected battery: version=%d capacity=%d available=%v err=%v", version, capacity, available, err)
	}
	getWheel := func() (exchangecontract.Product, map[string]int64) {
		t.Helper()
		products, expected := snapshot()
		for _, p := range products {
			if p.Values["Артикул"] == sku {
				return p, expected
			}
		}
		t.Fatal("wheel not in snapshot")
		return exchangecontract.Product{}, nil
	}
	wheel, _ := getWheel()
	if wheel.Available || wheel.Values["Ширина"] != "7.50" || wheel.Values["Количество комплектов"] != "0" ||
		wheel.Values["Диаметр ЦО(Dia)"] != "" || wheel.Values["Описание"] != row["Описание"] {
		t.Fatalf("unexpected snapshot: %+v", wheel)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), "DELETE FROM catalog.product_images WHERE product_id=$1", wheel.ID)
		_, _ = pool.Exec(context.Background(), "DELETE FROM catalog.products WHERE product_id=$1", wheel.ID)
	})
	if _, err := pool.Exec(ctx, "UPDATE catalog.products SET brand='preserve', is_available=true WHERE product_id=$1", wheel.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "UPDATE catalog.wheel_specs SET marking='preserve' WHERE product_id=$1", wheel.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO catalog.product_images(product_id,position,source_path,source_sha256,webp_path,width,height)
 VALUES($1,0,'a/one.jpg','one','one.webp',100,100),($1,1,'b/two.jpg','two','two.webp',100,100)`, wheel.ID); err != nil {
		t.Fatal(err)
	}
	wheel, expected = getWheel()
	if wheel.Values["Фото"] != "" {
		t.Fatal(wheel.Values)
	}
	command = exchangecontract.Command{ID: "c90f8554-242f-4e67-a8d5-8918c4e23302", Kind: "wheel", Expected: expected,
		Actions: []exchangecontract.Action{{Type: "update", ID: wheel.ID, Values: wheel.Values}}}
	wheel.Values["Фото"] = "foreign.jpg"

	wheel.Values["Цена(Руб)"] = "1.5"
	requireCode(post(command), 422)
	wheel.Values["Цена(Руб)"] = "1300"
	requireCode(post(command), 200)

	var brand, marking, photos string
	if err := pool.QueryRow(ctx, `SELECT p.brand,p.size,
 (SELECT string_agg(source_sha256,',' ORDER BY position) FROM catalog.product_images WHERE product_id=p.product_id)
 FROM catalog.product_details p WHERE product_id=$1`, wheel.ID).Scan(&brand, &marking, &photos); err != nil {
		t.Fatal(err)
	}
	saved, expected := getWheel()
	if brand != "preserve" || marking != "preserve" || photos != "one,two" ||
		!saved.Available || saved.Values["Фото"] != "" {
		t.Fatalf("unexpected stored wheel: %q %q %q %+v", brand, marking, photos, saved)
	}

	// Concurrent commands reviewed against one snapshot cannot both publish.
	disable := exchangecontract.Command{ID: "c90f8554-242f-4e67-a8d5-8918c4e23303", Kind: "wheel", Expected: expected,
		Actions: []exchangecontract.Action{{Type: "disable", ID: wheel.ID}}}
	if _, err := pool.Exec(ctx, "UPDATE catalog.product_images SET width=101 WHERE product_id=$1", wheel.ID); err != nil {
		t.Fatal(err)
	}
	requireCode(post(disable), 409)
	_, disable.Expected = getWheel()
	other := disable
	other.ID = "c90f8554-242f-4e67-a8d5-8918c4e23304"
	results := make(chan int, 2)
	go func() { results <- post(disable).Code }()
	go func() { results <- post(other).Code }()
	a, b := <-results, <-results
	if a+b != 609 || (a != 200 && b != 200) {
		t.Fatalf("concurrent responses %d, %d", a, b)
	}
	saved, _ = getWheel()
	if saved.Available || saved.Values["Цена(Руб)"] != "1300" {
		t.Fatalf("unexpected disabled wheel: %+v", saved)
	}
	t.Setenv("EXCHANGE_TOKEN_FILE", "")
	requireCode(request("GET", "snapshot", exchangecontract.Command{}, token, cookie, origin), 403)
}
