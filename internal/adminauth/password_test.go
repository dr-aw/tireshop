package adminauth

import (
	"strings"
	"testing"
)

func TestValidPassword(t *testing.T) {
	for _, tc := range []struct {
		password string
		valid    bool
	}{
		{"абвгдежзийкл", true}, {"абвгдежзийк", false}, {"aaaaaaaaaaaa", true},
		{"0123456789", false}, {"012345678901\n", false}, {"012345678901\x00", false},
		{"0123456789" + strings.Repeat("x", 1014), true}, {"0123456789" + strings.Repeat("x", 1015), false},
	} {
		if ValidPassword(tc.password) != tc.valid {
			t.Errorf("unexpected password validation result, bytes=%d, want %v", len(tc.password), tc.valid)
		}
	}
}
