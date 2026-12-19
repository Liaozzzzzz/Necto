package platform

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math/bits"
)

// dibToPNG converts an uncompressed Windows CF_DIB / CF_DIBV5 payload (a
// BITMAPINFOHEADER without a BMP file header) into PNG bytes. It supports
// 24-bit BGR and 32-bit BGRA pixels, BI_RGB and BI_BITFIELDS masks. This is the
// normalization required before a Windows clipboard image can be sent as
// necto/1 kind=image/png.
func dibToPNG(data []byte) ([]byte, error) {
	if len(data) == 0 {
		return nil, errors.New("platform: empty DIB")
	}
	base := 0
	pixelOffset := 0
	if len(data) >= 14 && data[0] == 'B' && data[1] == 'M' {
		base = 14
		pixelOffset = int(binary.LittleEndian.Uint32(data[10:14]))
	}
	if len(data)-base < 40 {
		return nil, errors.New("platform: short BITMAPINFOHEADER")
	}
	h := data[base:]
	headerSize := int(binary.LittleEndian.Uint32(h[0:4]))
	if headerSize < 40 || headerSize > len(h) {
		return nil, fmt.Errorf("platform: unsupported DIB header size %d", headerSize)
	}
	width := int(int32(binary.LittleEndian.Uint32(h[4:8])))
	heightSigned := int32(binary.LittleEndian.Uint32(h[8:12]))
	if width <= 0 || heightSigned == 0 {
		return nil, fmt.Errorf("platform: invalid DIB dimensions %dx%d", width, heightSigned)
	}
	topDown := heightSigned < 0
	height64 := int64(heightSigned)
	if height64 < 0 {
		height64 = -height64
	}
	if height64 > 1<<20 {
		return nil, fmt.Errorf("platform: DIB height %d is too large", height64)
	}
	height := int(height64)
	if width > 1<<20 || int64(width)*height64 > 100_000_000 {
		return nil, errors.New("platform: DIB is too large")
	}
	planes := binary.LittleEndian.Uint16(h[12:14])
	bitCount := int(binary.LittleEndian.Uint16(h[14:16]))
	compression := binary.LittleEndian.Uint32(h[16:20])
	if planes != 1 {
		return nil, fmt.Errorf("platform: DIB planes = %d", planes)
	}
	if compression != 0 && compression != 3 {
		return nil, fmt.Errorf("platform: unsupported DIB compression %d", compression)
	}
	if bitCount != 24 && bitCount != 32 {
		return nil, fmt.Errorf("platform: unsupported DIB bit depth %d", bitCount)
	}
	if pixelOffset == 0 {
		pixelOffset = base + headerSize
	}
	if pixelOffset < base+headerSize || pixelOffset > len(data) {
		return nil, errors.New("platform: invalid DIB pixel offset")
	}

	var redMask, greenMask, blueMask, alphaMask uint32
	maskOffset := headerSize
	if headerSize >= 52 {
		redMask = binary.LittleEndian.Uint32(h[40:44])
		greenMask = binary.LittleEndian.Uint32(h[44:48])
		blueMask = binary.LittleEndian.Uint32(h[48:52])
		alphaMask = binary.LittleEndian.Uint32(h[52:56])
	} else if compression == 3 {
		if len(h) < headerSize+12 {
			return nil, errors.New("platform: short DIB bitfield masks")
		}
		redMask = binary.LittleEndian.Uint32(h[headerSize : headerSize+4])
		greenMask = binary.LittleEndian.Uint32(h[headerSize+4 : headerSize+8])
		blueMask = binary.LittleEndian.Uint32(h[headerSize+8 : headerSize+12])
		maskOffset = headerSize + 12
	}
	if compression == 3 && (redMask == 0 || greenMask == 0 || blueMask == 0) {
		return nil, errors.New("platform: DIB bitfield masks are missing")
	}
	if pixelOffset < base+maskOffset {
		pixelOffset = base + maskOffset
	}
	stride := ((width*bitCount + 31) / 32) * 4
	if stride <= 0 || int64(stride)*int64(height) > int64(len(data)-pixelOffset) {
		return nil, fmt.Errorf("platform: DIB pixels do not fit in %d bytes", len(data))
	}

	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		srcRow := y
		if !topDown {
			srcRow = height - 1 - y
		}
		row := data[pixelOffset+srcRow*stride : pixelOffset+(srcRow+1)*stride]
		dst := img.Pix[y*img.Stride : y*img.Stride+width*4]
		for x := 0; x < width; x++ {
			var r, g, b, a uint8
			if bitCount == 24 {
				b, g, r, a = row[x*3], row[x*3+1], row[x*3+2], 0xff
			} else {
				px := binary.LittleEndian.Uint32(row[x*4 : x*4+4])
				if compression == 3 || (redMask|greenMask|blueMask) != 0 {
					r = dibMaskChannel(px, redMask)
					g = dibMaskChannel(px, greenMask)
					b = dibMaskChannel(px, blueMask)
					if alphaMask != 0 {
						a = dibMaskChannel(px, alphaMask)
					} else {
						a = 0xff
					}
				} else {
					b, g, r, a = row[x*4], row[x*4+1], row[x*4+2], 0xff
				}
			}
			// image.NRGBA stores R,G,B,A in that order. DIB is BGR(A).
			o := x * 4
			dst[o], dst[o+1], dst[o+2], dst[o+3] = r, g, b, a
		}
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return nil, fmt.Errorf("platform: encode DIB as PNG: %w", err)
	}
	return out.Bytes(), nil
}

func dibMaskChannel(value, mask uint32) uint8 {
	if mask == 0 {
		return 0
	}
	shift := bits.TrailingZeros32(mask)
	max := uint64(mask >> uint(shift))
	if max == 0 {
		return 0
	}
	part := uint64((value >> uint(shift)) & uint32(max))
	return uint8((part*255 + max/2) / max)
}
