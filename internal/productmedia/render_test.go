package productmedia

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"testing"

	"github.com/HugoSmits86/nativewebp"
)

func TestRender(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 100, 80))
	draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(2, 2, 98, 78), image.NewUniform(color.RGBA{200, 20, 10, 255}), image.Point{}, draw.Src)
	for _, format := range []string{"png", "jpeg", "webp"} {
		t.Run(format, func(t *testing.T) {
			var b bytes.Buffer
			var err error
			switch format {
			case "png":
				err = png.Encode(&b, img)
			case "jpeg":
				err = jpeg.Encode(&b, img, &jpeg.Options{Quality: 100})
			case "webp":
				err = nativewebp.Encode(&b, img, nil)
			}
			if err != nil {
				t.Fatal(err)
			}
			v, err := Render(b.Bytes())
			if err != nil {
				t.Fatal(err)
			}
			if format != "jpeg" && (v.Width != 96 || v.Height != 76) {
				t.Fatalf("trim: %dx%d", v.Width, v.Height)
			}
			for _, tc := range []struct {
				data []byte
				w, h int
			}{{v.Full, v.Width, v.Height}, {v.Catalog, 640, 480}, {v.Small, 320, 320}} {
				cfg, kind, err := image.DecodeConfig(bytes.NewReader(tc.data))
				if err != nil || kind != "webp" || cfg.Width != tc.w || cfg.Height != tc.h {
					t.Fatalf("output %s %+v %v", kind, cfg, err)
				}
			}
		})
	}
}
func TestOrientationAndAlpha(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 2, 3))
	img.SetNRGBA(0, 0, color.NRGBA{R: 255, A: 255})
	img.SetNRGBA(1, 2, color.NRGBA{B: 255, A: 255})
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	exif := []byte{'E', 'x', 'i', 'f', 0, 0, 'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0}
	segment := []byte{0xff, 0xe1, 0, 0}
	binary.BigEndian.PutUint16(segment[2:], uint16(len(exif)+2))
	data := append(append(append([]byte{}, b.Bytes()[:2]...), segment...), exif...)
	data = append(data, b.Bytes()[2:]...)
	v, err := Render(data)
	if err != nil || v.Width != 3 || v.Height != 2 {
		t.Fatalf("orientation: %+v %v", v, err)
	}
	flat := orientAndFlatten(img, 6)
	if got := flat.RGBAAt(2, 0); got.R != 255 || got.G != 0 {
		t.Fatalf("rotation: %v", got)
	}
	if got := flat.RGBAAt(1, 0); got != (color.RGBA{255, 255, 255, 255}) {
		t.Fatalf("alpha: %v", got)
	}
}
func TestReject(t *testing.T) {
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	pngData := b.Bytes()
	animated := append([]byte{}, pngData[:33]...)
	animated = append(animated, []byte{0, 0, 0, 0, 'a', 'c', 'T', 'L', 0, 0, 0, 0}...)
	animated = append(animated, pngData[33:]...)
	oversized := append([]byte{}, pngData...)
	binary.BigEndian.PutUint32(oversized[16:20], 24000001) // Header CRC is intentionally irrelevant to pre-decode bounds validation.
	for _, data := range [][]byte{nil, []byte("GIF89a"), animated, oversized, pngData[:20]} {
		if _, err := Render(data); err == nil {
			t.Fatal("accepted invalid image")
		}
	}
}
func TestConservativeTrim(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 100, 100))
	draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
	draw.Draw(img, image.Rect(10, 10, 90, 90), image.Black, image.Point{}, draw.Src)
	got := trim(img)
	if got.Bounds().Dx() != 100 || got.Bounds().Dy() != 100 {
		t.Fatal("trimmed a broad white border")
	}
}
