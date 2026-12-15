package main

import (
	"strings"
	"testing"
)

func TestReadReport(t *testing.T) {
	const header = "day,name,quantity,total_rub\n"
	const sale = "2025-04-02,\"Wheel, synthetic\",2,300\n"
	got, err := readReport(strings.NewReader(header + sale + sale))
	if err != nil || len(got.items) != 2 || got.items[0] != got.items[1] || got.items[0].UnitPriceRub != 150 || got.quantity != 4 || got.amount != 600 {
		t.Fatalf("two identical deals: %+v %v", got, err)
	}
	for _, bad := range []string{"", "total", "2025-02-29,Test,1,1", "2025-01-02, ,1,500", "2025-01-02,Test,3,500", "2025-01-02,Test,0,1", "2025-01-02,Test,1,-1", "2025-01-02,Test,1,9007199254740992", "2026-12-16,Test,1,100"} {
		if _, err := readReport(strings.NewReader(header + bad)); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}
