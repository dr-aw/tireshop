//go:build integration

package httpapi

import (
	"bytes"
	"encoding/json/v2"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/xuri/excelize/v2"

	"tireshop/internal/exchangeapi"
	"tireshop/internal/exchangexlsx"
	"tireshop/internal/requestsapi"
)

func exchangeTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	cfg, err := pgxpool.ParseConfig("")
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["role"] = os.Getenv("TIRESHOP_TEST_DB") + "_exchange"
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func TestWorkbookExchange(t *testing.T) {
	catalog, requests := apiPools(t)
	pool := exchangeTestPool(t)
	if _, err := pool.Exec(t.Context(), "SELECT 1 FROM catalog.products"); err == nil {
		t.Fatal("exchange role can read catalog directly")
	}
	const origin = "http://127.0.0.1:5173"
	const sku = "SH-EXCHANGE-TEST"
	token := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(token, []byte("synthetic-integration-token-for-exchange"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("EXCHANGE_TOKEN_FILE", token)
	t.Setenv("APP_ORIGINS", origin)
	provisionTestAdmin(t, adminDB(t), "exchange-test")
	rs := httptest.NewServer(requestsapi.Requests(requests, []string{origin}))
	defer rs.Close()
	t.Setenv("ADMIN_SESSION_URL", rs.URL+"/api/admin/session")
	cs := httptest.NewServer(Catalog(catalog))
	defer cs.Close()
	t.Setenv("EXCHANGE_CATALOG_URL", cs.URL)
	handler, err := exchangeapi.Exchange(t.Context(), pool, []string{origin})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(handler)
	defer server.Close()
	var cookie *http.Cookie
	call := func(method, target, media string, body []byte, want int) []byte {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), method, target, bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", media)
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Admin-Request", "1")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		out, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != want {
			t.Fatalf("%s %s: %d want %d: %.600s", method, target, resp.StatusCode, want, out)
		}
		if cookies := resp.Cookies(); len(cookies) > 0 {
			cookie = cookies[0]
		}
		return out
	}
	base := server.URL + "/api/admin/exchange"
	call("POST", base+"/exports", "application/json", []byte("{}"), 401)
	call("POST", rs.URL+"/api/admin/login", "application/json", []byte(`{"username":"exchange-test","password":"synthetic-test-password"}`), 200)
	var existing, removed string
	for _, item := range []struct {
		sku string
		id  *string
	}{{sku, &existing}, {sku + "-removed", &removed}} {
		if err := catalog.QueryRow(t.Context(), `INSERT INTO catalog.products(name,sku,unit_price_rub,stock,description) VALUES('Тестовая шина',$1,1500,3,'Исходное описание') RETURNING product_id::text`, item.sku).Scan(item.id); err != nil {
			t.Fatal(err)
		}
	}
	var links struct {
		Tyre  string `json:"tyre"`
		Wheel string `json:"wheel"`
	}
	if err = json.Unmarshal(call("POST", base+"/exports", "application/json", []byte("{}"), 201), &links); err != nil {
		t.Fatal(err)
	}
	rows := []exchangexlsx.Row{}
	for _, code := range []string{sku, sku + "-new"} {
		rows = append(rows, exchangexlsx.Row{Values: map[string]string{"Артикул": code, "Название": "Тестовая шина", "Цена": "1750", "Количество": "0"}})
	}
	rows[1].Values["Количество"] = "2"
	book, err := exchangexlsx.Export("tyre", rows)
	if err != nil {
		t.Fatal(err)
	}
	workbook, err := excelize.OpenReader(bytes.NewReader(book))
	if err != nil {
		t.Fatal(err)
	}
	defer workbook.Close()
	if err = workbook.RemoveCol("Учёт шин", "M"); err != nil {
		t.Fatal(err)
	}
	for cell, value := range map[string]string{"O1": "Фото", "O2": "неизвестное.jpg"} {
		if err = workbook.SetCellStr("Учёт шин", cell, value); err != nil {
			t.Fatal(err)
		}
	}
	partial, err := workbook.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	book = partial.Bytes()
	var j exchangeapi.Preview
	decode := func(b []byte) {
		t.Helper()
		if err := json.Unmarshal(b, &j); err != nil {
			t.Fatal(err)
		}
	}
	upload := func() {
		t.Helper()
		var waiting struct {
			ID      string `json:"id"`
			Pending bool   `json:"pending"`
		}
		if err := json.Unmarshal(call("POST", base+"/imports", "application/octet-stream", book, 202), &waiting); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			req, _ := http.NewRequest("GET", base+"/imports/"+waiting.ID, nil)
			req.AddCookie(cookie)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			b, err := io.ReadAll(res.Body)
			res.Body.Close()
			if err != nil {
				t.Fatal(err)
			}
			switch res.StatusCode {
			case 200:
				decode(b)
				return
			case 202:
				time.Sleep(10 * time.Millisecond)
			default:
				t.Fatalf("preview %d %s", res.StatusCode, b)
			}
		}
		t.Fatal("comparison timed out")
	}
	upload()
	if !slices.Equal(j.Missing, []string{"Описание"}) {
		t.Fatal(j.Missing)
	}
	target := base + "/imports/" + j.ID
	selectRows := func() {
		t.Helper()
		want := map[string]string{sku: "update", sku + "-new": "add", sku + "-removed": "disable"}
		var keys []string
		for _, r := range j.Rows {
			if status, ok := want[r.SKU]; ok {
				if r.Status != status {
					t.Fatalf("expected %s for %s; got %+v", status, r.SKU, r)
				}
				keys = append(keys, r.Key)
				delete(want, r.SKU)
			}
		}
		if len(want) > 0 {
			t.Fatal("missing actions", want)
		}
		data, _ := json.Marshal(map[string]any{"revision": j.Revision, "selected": keys})
		decode(call("PUT", target+"/decisions", "application/json", data, 200))
	}
	selectRows()
	if _, err = catalog.Exec(t.Context(), "UPDATE catalog.products SET stock=stock-1,version=version+1 WHERE product_id=$1", existing); err != nil {
		t.Fatal(err)
	}
	apply := func(status int) []byte {
		data, _ := json.Marshal(map[string]int64{"revision": j.Revision})
		return call("POST", target+"/apply", "application/json", data, status)
	}
	apply(409)
	decode(call("GET", target, "", nil, 200))
	if len(j.Selected) > 0 {
		t.Fatal("stale decisions retained")
	}
	selectRows()
	decode(apply(200))
	if !j.Applied {
		t.Fatal("apply missing result")
	}
	apply(200)
	var price, stock, count int
	var available bool
	if err = catalog.QueryRow(t.Context(), "SELECT unit_price_rub,stock FROM catalog.products WHERE product_id=$1", existing).Scan(&price, &stock); err != nil || price != 1750 || stock != 0 {
		t.Fatal(price, stock, err)
	}
	if err = catalog.QueryRow(t.Context(), "SELECT is_available,stock FROM catalog.products WHERE product_id=$1", removed).Scan(&available, &stock); err != nil || available || stock != 3 {
		t.Fatal(available, stock, err)
	}
	if err = catalog.QueryRow(t.Context(), "SELECT count(*) FROM catalog.products WHERE sku=$1", sku+"-new").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	// Both links remain tied to the snapshot taken before the upload.
	for _, kind := range []string{"tyre", "wheel"} {
		data := call("GET", server.URL+map[string]string{"tyre": links.Tyre, "wheel": links.Wheel}[kind], "", nil, 200)
		got, list, err := exchangexlsx.Parse(data)
		if err != nil || got != kind {
			t.Fatal(got, err)
		}
		if kind == "tyre" {
			found := false
			for _, r := range list {
				if r.Values["Артикул"] == sku {
					found = r.Values["Цена"] == "1500" && r.Values["Количество"] == "3"
				}
			}
			if !found {
				t.Fatal("download lost original snapshot")
			}
		}
	}
	if err = json.Unmarshal(call("POST", base+"/exports", "application/json", []byte("{}"), 201), &links); err != nil {
		t.Fatal(err)
	}
	_, current, err := exchangexlsx.Parse(call("GET", server.URL+links.Tyre, "", nil, 200))
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range current {
		code := row.Values["Артикул"]
		if code == sku || code == sku+"-new" || code == sku+"-removed" {
			t.Fatal("archived or hidden product exported", code)
		}
	}
	upload()
	target = base + "/imports/" + j.ID
	var restoreKey string
	for _, r := range j.Rows {
		switch r.SKU {
		case sku:
			if r.Status != "same" {
				t.Fatalf("repeat upload: %+v", r)
			}
		case sku + "-removed":
			t.Fatalf("absent disabled tyre appeared in comparison: %+v", r)
		case sku + "-new":
			if r.Status != "update" || !slices.Equal(r.Changes, []exchangeapi.Change{{Field: "Доступность", Before: "Отключён", After: "Доступен"}}) {
				t.Fatalf("expected reactivation: %+v", r)
			}
			restoreKey = r.Key
		}
	}
	if restoreKey == "" {
		t.Fatal("disabled tyre missing from comparison")
	}
	var hiddenID, restoredID string
	if err = catalog.QueryRow(t.Context(), "SELECT product_id::text,is_available FROM catalog.products WHERE sku=$1", sku+"-new").Scan(&hiddenID, &available); err != nil || available {
		t.Fatal(hiddenID, available, err)
	}
	data, _ := json.Marshal(map[string]any{"revision": j.Revision, "selected": []string{restoreKey}})
	decode(call("PUT", target+"/decisions", "application/json", data, 200))
	decode(apply(200))
	apply(200)
	if err = catalog.QueryRow(t.Context(), "SELECT product_id::text,is_available FROM catalog.products WHERE sku=$1", sku+"-new").Scan(&restoredID, &available); err != nil || !available || restoredID != hiddenID {
		t.Fatal(restoredID, hiddenID, available, err)
	}
	rows[0].Values["Количество"] = "4"
	book, err = exchangexlsx.Export("tyre", rows)
	if err != nil {
		t.Fatal(err)
	}
	upload()
	target = base + "/imports/" + j.ID
	restoreKey = ""
	for _, row := range j.Rows {
		if row.SKU == sku && row.Status == "update" && strings.Contains(row.Message, "Восстановить") {
			restoreKey = row.Key
		}
	}
	if restoreKey == "" {
		t.Fatal("missing archive restoration")
	}
	data, _ = json.Marshal(map[string]any{"revision": j.Revision, "selected": []string{restoreKey}})
	decode(call("PUT", target+"/decisions", "application/json", data, 200))
	decode(apply(200))
	if err = catalog.QueryRow(t.Context(), "SELECT stock,is_available FROM catalog.products WHERE product_id=$1", existing).Scan(&stock, &available); err != nil || stock != 4 || !available {
		t.Fatal(stock, available, err)
	}
}
