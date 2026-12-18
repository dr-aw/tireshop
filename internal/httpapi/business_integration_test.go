//go:build integration

package httpapi

import (
	"encoding/json/v2"
	"fmt"
	"strconv"
	"strings"
	"testing"
)

func testBusinessHTTP(t *testing.T, call func(string, string, string, int) string, admin, operator func()) {
	t.Helper()
	check := func(s string, patterns ...string) {
		t.Helper()
		for _, p := range patterns {
			if !strings.Contains(s, p) {
				t.Fatalf("missing %q in %s", p, s)
			}
		}
	}
	var baseline struct {
		Total string `json:"total_rub"`
	}
	if err := json.Unmarshal([]byte(call("GET", "debts", "", 200)), &baseline); err != nil {
		t.Fatal(err)
	}
	initial, err := strconv.ParseInt(baseline.Total, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	const id = "00000000-0000-4000-9000-000000000001"
	const task = `{"id":"` + id + `","title":"Позвонить","contact":"+7 (000) 000-05-12"}`
	const calendar = "calendar?from=2001-01-01&to=2001-01-31"
	call("POST", "tasks", strings.Replace(task, "Позвонить", " ", 1), 422)
	check(call("POST", "tasks", task, 201), `"version":1`, `"day":""`)
	check(call("GET", "tasks?day=undated&status=open", "", 200), id)
	call("POST", "tasks", strings.Replace(task, "Позвонить", "Другое", 1), 409)
	admin()
	call("POST", "tasks", task, 409)
	check(call("POST", "tasks/search", `{"query":"0000512"}`, 200), id)
	check(call("POST", "tasks/search", `{"query":"звонить"}`, 200), id)
	const edit = `{"title":"Встреча","day":"2001-01-14","version":1}`
	call("PUT", "tasks/"+id, strings.Replace(edit, "01-14", "02-30", 1), 422)
	check(call("PUT", "tasks/"+id, edit, 200), `"version":2`, `"updated_by":"roles-admin"`)
	call("PUT", "tasks/"+id, edit, 409)
	operator()
	check(call("POST", "tasks", task, 201), `"version":2`)
	check(call("GET", "tasks?day=overdue", "", 200), id)
	check(call("GET", calendar, "", 200), `"day":"2001-01-14"`, `"total":1`, `"done":0`)
	call("PUT", "tasks/"+id, `{"version":2,"title":"Встреча","day":"2001-01-15","done":true}`, 200)
	check(call("GET", "tasks/"+id, "", 200), `"done":true`)
	check(call("GET", calendar, "", 200), `"day":"2001-01-15"`, `"done":1`)
	check(call("GET", "tasks?day=2001-01-14", "", 200), `"total":0`)
	call("GET", "calendar?from=2001-01-01&to=2005-01-01", "", 422)
	const sale = `{"key":"00000000-0000-4000-9000-000000000777","channel":"direct","text_item":{"name":"Synthetic","day":"2001-01-14","quantity":1,"unit_price_rub":60000}}`
	var created struct {
		ID string `json:"request_id"`
	}
	if err := json.Unmarshal([]byte(call("POST", "requests", sale, 201)), &created); err != nil || created.ID == "" {
		t.Fatal("sale creation failed")
	}
	const period = "finance?from=2001-01-01&to=2001-01-31"
	before := call("GET", period, "", 200)
	check(before, `"amount_rub":"60000"`)
	debt := `{"id":"` + id + `","request_id":"` + created.ID + `","debtor":"Север","opened_on":"2001-01-14","due_on":"2001-01-18","balance_rub":36000}`
	for _, bad := range []string{strings.Replace(debt, "36000", "60001", 1), strings.Replace(debt, "36000", "0", 1), strings.Replace(debt, "01-14", "01-13", 1), strings.Replace(debt, "01-18", "01-13", 1)} {
		call("POST", "debts", bad, 422)
	}
	check(call("POST", "debts", debt, 201), `"sale_total_rub":60000`)
	check(call("POST", "debts", debt, 201), id)
	check(call("GET", "debts?request_id="+created.ID, "", 200), id)
	call("POST", "debts", strings.Replace(debt, id, "00000000-0000-4000-9000-000000000002", 1), 409)
	admin()
	update := strings.Replace(debt, `"balance_rub":36000`, `"version":1,"balance_rub":10000`, 1)
	call("PUT", "debts/"+id, strings.Replace(update, `,"balance_rub":10000`, "", 1), 422)
	check(call("PUT", "debts/"+id, update, 200), `"version":2`)
	call("PUT", "debts/"+id, update, 409)
	operator()
	check(call("POST", "debts", debt, 201), `"balance_rub":10000`)
	check(call("GET", "debts?opened_on=2001-01-14", "", 200), `"filtered_rub":"10000"`)
	check(call("GET", "debts?status=open&due_on=2001-01-18", "", 200), id)
	paid := strings.Replace(debt, `"balance_rub":36000`, `"version":2,"balance_rub":0`, 1)
	call("PUT", "debts/"+id, paid, 200)
	check(call("GET", "debts?status=open&due_on=2001-01-18", "", 200), `"items":[]`)
	check(call("GET", "debts?status=paid", "", 200), id)
	if call("GET", period, "", 200) != before {
		t.Fatal("debt affected revenue")
	}
	call("PUT", "requests/"+created.ID, `{"version":1,"status":"cancelled","comment":"synthetic cancellation"}`, 200)
	check(call("GET", "debts/"+id, "", 200), `"sale_cancelled":true`)
	check(call("PUT", "debts/"+id, strings.Replace(update, `"version":1`, `"version":3`, 1), 200), `"balance_rub":10000`)
	for i := 10; i < 36; i++ {
		call("POST", "debts", fmt.Sprintf(`{"id":"00000000-0000-4000-9000-%012d","debtor":"Example %d","contact":"000-111-222","balance_rub":100,"opened_on":"2001-01-10"}`, i, i), 201)
	}
	check(call("POST", "debts/search", `{"query":"000111"}`, 200), `"has_more":true`, `"filtered_rub":"2600"`)
	check(call("POST", "debts/search?offset=25", `{"query":"EXAMPLE"}`, 200), `"has_more":false`, `"filtered_rub":"2600"`, fmt.Sprintf(`"total_rub":"%d"`, initial+12600))
}
