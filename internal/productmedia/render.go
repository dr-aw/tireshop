// Package productmedia renders product photographs without native dependencies.
package productmedia

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/jpeg"
	_ "image/png"

	"github.com/HugoSmits86/nativewebp"
	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

// Variants contains metadata-free WebP images and the cleaned full-frame size.
type Variants struct {
	Full, Catalog, Small []byte
	Width, Height        int
}

// Render validates and renders a single still JPEG, PNG, or WebP photograph.
func Render(data []byte) (Variants, error) {
	var result Variants
	format, orientation, err := inspect(data)
	if err != nil {
		return result, err
	}
	cfg, decodedFormat, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || decodedFormat != format {
		return result, errors.New("invalid image header")
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > 24_000_000 {
		return result, errors.New("image exceeds dimension limit")
	}
	src, decodedFormat, err := image.Decode(bytes.NewReader(data))
	if err != nil || decodedFormat != format {
		return result, errors.New("invalid image data")
	}
	clean := orientAndFlatten(src, orientation)
	clean = trim(clean)
	result.Width, result.Height = clean.Bounds().Dx(), clean.Bounds().Dy()
	for _, v := range []struct {
		dst *[]byte
		img image.Image
	}{{&result.Full, clean}, {&result.Catalog, crop(clean, 640, 480)}, {&result.Small, crop(clean, 320, 320)}} {
		var b bytes.Buffer
		if err := nativewebp.Encode(&b, v.img, nil); err != nil {
			return Variants{}, fmt.Errorf("encode webp: %w", err)
		}
		*v.dst = b.Bytes()
	}
	return result, nil
}

// inspect parses container metadata without decoding pixels. Bounds checks also
// ensure truncated metadata cannot hide animation or an orientation tag.
func inspect(b []byte) (string, int, error) {
	orientation := 1
	bad := errors.New("unsupported or malformed image")
	if len(b) >= 2 && b[0] == 0xff && b[1] == 0xd8 {
		for p := 2; p < len(b); {
			if b[p] != 0xff {
				return "", 0, bad
			}
			for p < len(b) && b[p] == 0xff {
				p++
			}
			if p >= len(b) {
				return "", 0, bad
			}
			marker := b[p]
			p++
			if marker == 0xda || marker == 0xd9 {
				return "jpeg", orientation, nil
			}
			if marker == 0x01 || marker >= 0xd0 && marker <= 0xd7 {
				continue
			}
			if p+2 > len(b) {
				return "", 0, bad
			}
			n := int(binary.BigEndian.Uint16(b[p:]))
			if n < 2 || n > len(b)-p {
				return "", 0, bad
			}
			if marker == 0xe1 && n >= 8 && string(b[p+2:p+8]) == "Exif\x00\x00" {
				orientation = exifOrientation(b[p+8 : p+n])
			}
			p += n
		}
		return "", 0, bad
	}
	if len(b) >= 8 && bytes.Equal(b[:8], []byte("\x89PNG\r\n\x1a\n")) {
		for p := 8; p+12 <= len(b); {
			n := uint64(binary.BigEndian.Uint32(b[p:]))
			if n > uint64(len(b)-p-12) {
				return "", 0, bad
			}
			typ := string(b[p+4 : p+8])
			chunk := b[p+8 : p+8+int(n)]
			if typ == "acTL" {
				return "", 0, errors.New("animated images are unsupported")
			}
			if typ == "eXIf" {
				orientation = exifOrientation(chunk)
			}
			p += 12 + int(n)
			if typ == "IEND" {
				return "png", orientation, nil
			}
		}
		return "", 0, bad
	}
	if len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP" {
		size := uint64(binary.LittleEndian.Uint32(b[4:8])) + 8
		if size != uint64(len(b)) {
			return "", 0, bad
		}
		for p := 12; p < len(b); {
			if p+8 > len(b) {
				return "", 0, bad
			}
			n := uint64(binary.LittleEndian.Uint32(b[p+4:]))
			padded := n + (n & 1)
			if padded > uint64(len(b)-p-8) {
				return "", 0, bad
			}
			typ := string(b[p : p+4])
			chunk := b[p+8 : p+8+int(n)]
			if typ == "ANIM" || typ == "ANMF" || typ == "VP8X" && len(chunk) > 0 && chunk[0]&2 != 0 {
				return "", 0, errors.New("animated images are unsupported")
			}
			if typ == "EXIF" {
				if bytes.HasPrefix(chunk, []byte("Exif\x00\x00")) {
					chunk = chunk[6:]
				}
				orientation = exifOrientation(chunk)
			}
			p += 8 + int(padded)
		}
		return "webp", orientation, nil
	}
	return "", 0, bad
}

func exifOrientation(b []byte) int {
	if len(b) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(b[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	if order.Uint16(b[2:4]) != 42 {
		return 1
	}
	off := uint64(order.Uint32(b[4:8]))
	if off+2 > uint64(len(b)) {
		return 1
	}
	count := int(order.Uint16(b[off:]))
	p := int(off) + 2
	for i := 0; i < count && p+12 <= len(b); i, p = i+1, p+12 {
		if order.Uint16(b[p:]) == 0x112 && order.Uint16(b[p+2:]) == 3 && order.Uint32(b[p+4:]) == 1 {
			v := int(order.Uint16(b[p+8:]))
			if v >= 1 && v <= 8 {
				return v
			}
			return 1
		}
	}
	return 1
}

func orientAndFlatten(src image.Image, o int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	ow, oh := w, h
	if o >= 5 {
		ow, oh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, ow, oh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			dx, dy := x, y
			switch o {
			case 2:
				dx = w - 1 - x
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dy = h - 1 - y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			r, g, bl, a := src.At(b.Min.X+x, b.Min.Y+y).RGBA()
			dst.SetRGBA(dx, dy, color.RGBA{uint8((r + 0xffff - a) >> 8), uint8((g + 0xffff - a) >> 8), uint8((bl + 0xffff - a) >> 8), 255})
		}
	}
	return dst
}

// Trim only completely white exterior lines, at most 5% on any side. If
// the white area extends beyond that limit, leave that entire side untouched.
func trim(src *image.RGBA) *image.RGBA {
	w, h := src.Bounds().Dx(), src.Bounds().Dy()
	whiteRow := func(y int) bool {
		for x := 0; x < w; x++ {
			if src.RGBAAt(x, y) != (color.RGBA{255, 255, 255, 255}) {
				return false
			}
		}
		return true
	}
	whiteCol := func(x int) bool {
		for y := 0; y < h; y++ {
			if src.RGBAAt(x, y) != (color.RGBA{255, 255, 255, 255}) {
				return false
			}
		}
		return true
	}
	l, r, t, b := 0, 0, 0, 0
	for l < w && whiteCol(l) {
		l++
	}
	for r < w-l && whiteCol(w-1-r) {
		r++
	}
	for t < h && whiteRow(t) {
		t++
	}
	for b < h-t && whiteRow(h-1-b) {
		b++
	}
	if l > w/20 {
		l = 0
	}
	if r > w/20 {
		r = 0
	}
	if t > h/20 {
		t = 0
	}
	if b > h/20 {
		b = 0
	}
	if l+r >= w || t+b >= h {
		return src
	}
	dst := image.NewRGBA(image.Rect(0, 0, w-l-r, h-t-b))
	draw.Draw(dst, dst.Bounds(), src, image.Pt(l, t), draw.Src)
	return dst
}
func crop(src image.Image, w, h int) *image.RGBA {
	b := src.Bounds()
	sw, sh := b.Dx(), b.Dy()
	rect := b
	if int64(sw)*int64(h) > int64(sh)*int64(w) {
		cw := sh * w / h
		rect.Min.X += (sw - cw) / 2
		rect.Max.X = rect.Min.X + cw
	} else {
		ch := sw * h / w
		rect.Min.Y += (sh - ch) / 2
		rect.Max.Y = rect.Min.Y + ch
	}
	if rect.Empty() {
		rect = b
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, rect, draw.Src, nil)
	return dst
}
