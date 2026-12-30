package pairing

import (
	"testing"

	"github.com/liaozzzzzz/necto/core/ids"
)

func FuzzPairingWireDecodersNoPanic(f *testing.F) {
	cPub := seq(0x20, 32)
	cID, _ := ids.DeviceID(cPub)
	hello, _ := EncodePairHello(PairHello{
		JoinToken: seq(1, 32), DeviceID: cID, IDPub: cPub,
		XPub: seq(0x40, 32), Nonce: seq(0x60, 32),
	})
	accept, _ := EncodePairAccept(PairAccept{
		IDPub: seq(0x80, 32), XPub: seq(0xa0, 32), Nonce: seq(0xc0, 32),
		Confirm: seq(0x10, 64), WrapC: []byte{1, 2, 3},
	})
	confirm, _ := EncodePairConfirm(PairConfirm{Confirm: seq(0x30, 64), Ack: true})
	f.Add(hello, uint8(0))
	f.Add(accept, uint8(1))
	f.Add(confirm, uint8(2))
	f.Add([]byte{0xff}, uint8(3))
	f.Add([]byte{}, uint8(4))
	f.Add([]byte("necto://pair?v=1&group=x&inv=y&t=z&exp=1"), uint8(5))

	f.Fuzz(func(t *testing.T, data []byte, which uint8) {
		switch which % 6 {
		case 0:
			_, _ = DecodePairHello(data)
		case 1:
			_, _ = DecodePairAccept(data)
		case 2:
			_, _ = DecodePairConfirm(data)
		case 3:
			_, _ = DecodePairWrap(data)
		case 4:
			_, _ = decodeMap(data)
		case 5:
			_, _ = ParseURI(string(data))
		}
	})
}
