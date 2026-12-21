package catalogsource

import (
	"strings"
	"testing"
)

func TestGalleryRequiresExactSKUHashAndFullFrame(t *testing.T) {
	hash := strings.Repeat("a", 64)
	m := Media{ProductID: ProductID("TEST-1"), SHA256: hash, WebPPath: "/media/v4/TEST-1/" + hash + "/full.webp", Width: 1920, Height: 1440}
	if !m.validFor("TEST-1") || m.validFor("TEST-2") {
		t.Fatal("incorrect gallery ownership")
	}
	for _, path := range []string{strings.Replace(m.WebPPath, hash, strings.Repeat("b", 64), 1), strings.Replace(m.WebPPath, "full.webp", "catalog.webp", 1), m.WebPPath + "/../full.webp"} {
		invalid := m
		invalid.WebPPath = path
		if invalid.validFor("TEST-1") {
			t.Errorf("accepted %q", path)
		}
	}
	m.Width = 0
	if m.validFor("TEST-1") {
		t.Error("accepted empty frame")
	}
}
