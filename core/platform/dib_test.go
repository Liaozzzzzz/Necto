package platform

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func TestDIB24BottomUpToPNG(t *testing.T) {
	// 2x2 24bpp BI_RGB with a padding byte per row; pixels are BGRA-less B,G,R.
	// Bottom row is red/green, top row is blue/white (bottom-up storage).
	const width, height, stride = 2, 2, 8
	data := make([]byte, 40+stride*height)
	binary.LittleEndian.PutUint32(data[0:4], 40)
	binary.LittleEndian.PutUint32(data[4:8], width)
	binary.LittleEndian.PutUint32(data[8:12], uint32(height))
	binary.LittleEndian.PutUint16(data[12:14], 1)
	binary.LittleEndian.PutUint16(data[14:16], 24)
	binary.LittleEndian.PutUint32(data[16:20], 0) // BI_RGB
	// bottom row: red (B=0,G=0,R=255), green (B=0,G=255,R=0)
	copy(data[40:], []byte{0, 0, 255, 0, 255, 0, 0, 0})
	// top row: blue (B=255,G=0,R=0), white (B=255,G=255,R=255)
	copy(data[40+stride:], []byte{255, 0, 0, 255, 255, 255, 0, 0})

	out, err := dibToPNG(data)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	if img.Bounds().Dx() != width || img.Bounds().Dy() != height {
		t.Fatalf("PNG bounds = %v", img.Bounds())
	}
	check := func(x, y int, r, g, b uint8) {
		t.Helper()
		got := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
		if got.R != r || got.G != g || got.B != b {
			t.Fatalf("pixel %d,%d = %d,%d,%d want %d,%d,%d", x, y, got.R, got.G, got.B, r, g, b)
		}
	}
	check(0, 1, 255, 0, 0)
	check(1, 1, 0, 255, 0)
	check(0, 0, 0, 0, 255)
	check(1, 0, 255, 255, 255)
}

func TestDIB32TopDownWithAlphaMask(t *testing.T) {
	const width, height = 1, 2
	data := make([]byte, 124+width*height*4)
	binary.LittleEndian.PutUint32(data[0:4], 124)
	binary.LittleEndian.PutUint32(data[4:8], width)
	negativeHeight := -int32(height)
	binary.LittleEndian.PutUint32(data[8:12], uint32(negativeHeight)) // top-down
	binary.LittleEndian.PutUint16(data[12:14], 1)
	binary.LittleEndian.PutUint16(data[14:16], 32)
	binary.LittleEndian.PutUint32(data[16:20], 3) // BI_BITFIELDS
	binary.LittleEndian.PutUint32(data[40:44], 0x00ff0000)
	binary.LittleEndian.PutUint32(data[44:48], 0x0000ff00)
	binary.LittleEndian.PutUint32(data[48:52], 0x000000ff)
	binary.LittleEndian.PutUint32(data[52:56], 0xff000000)
	// top pixel: opaque red (B=0,G=0,R=255,A=255), bottom: half transparent blue.
	binary.LittleEndian.PutUint32(data[124:128], 0xffff0000)
	binary.LittleEndian.PutUint32(data[128:132], 0x800000ff)

	out, err := dibToPNG(data)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatal(err)
	}
	top := color.NRGBAModel.Convert(img.At(0, 0)).(color.NRGBA)
	if top.R != 255 || top.G != 0 || top.B != 0 || top.A != 255 {
		t.Fatalf("top pixel = %+v", top)
	}
	bottom := color.NRGBAModel.Convert(img.At(0, 1)).(color.NRGBA)
	if bottom.R != 0 || bottom.G != 0 || bottom.B != 255 || bottom.A != 128 {
		t.Fatalf("bottom pixel = %+v, want transparent blue", bottom)
	}
}

func TestDIBRejectsBadInput(t *testing.T) {
	if _, err := dibToPNG(nil); err == nil {
		t.Fatal("empty DIB accepted")
	}
	if _, err := dibToPNG(make([]byte, 40)); err == nil {
		t.Fatal("zero-sized DIB accepted")
	}
	bad := make([]byte, 40)
	binary.LittleEndian.PutUint32(bad[0:4], 40)
	binary.LittleEndian.PutUint32(bad[4:8], 1)
	binary.LittleEndian.PutUint32(bad[8:12], 1)
	binary.LittleEndian.PutUint16(bad[12:14], 1)
	binary.LittleEndian.PutUint16(bad[14:16], 8)
	binary.LittleEndian.PutUint32(bad[16:20], 0)
	if _, err := dibToPNG(bad); err == nil {
		t.Fatal("8bpp DIB accepted")
	}
}

func TestPNGToDIBV5RoundTrip(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 2, 2))
	src.SetNRGBA(0, 0, color.NRGBA{R: 255, G: 0, B: 0, A: 255})
	src.SetNRGBA(1, 0, color.NRGBA{R: 0, G: 255, B: 0, A: 128})
	src.SetNRGBA(0, 1, color.NRGBA{R: 0, G: 0, B: 255, A: 255})
	src.SetNRGBA(1, 1, color.NRGBA{R: 255, G: 255, B: 255, A: 0})
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, src); err != nil {
		t.Fatal(err)
	}
	dib, err := pngToDIBV5(encoded.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if len(dib) != 124+2*2*4 || binary.LittleEndian.Uint32(dib[0:4]) != 124 ||
		binary.LittleEndian.Uint32(dib[16:20]) != 3 {
		t.Fatalf("DIB header fields are wrong: % x", dib[:24])
	}
	roundTrip, err := dibToPNG(dib)
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(roundTrip))
	if err != nil {
		t.Fatal(err)
	}
	for y := 0; y < 2; y++ {
		for x := 0; x < 2; x++ {
			want := src.NRGBAAt(x, y)
			got := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
			if got != want {
				t.Fatalf("pixel %d,%d = %+v want %+v", x, y, got, want)
			}
		}
	}
	if _, err := pngToDIBV5([]byte("not a png")); err == nil {
		t.Fatal("invalid PNG accepted")
	}
}
