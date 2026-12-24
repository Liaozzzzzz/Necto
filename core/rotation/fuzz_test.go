package rotation

import "testing"

func FuzzRotationDecodersNoPanic(f *testing.F) {
	rot, _ := (Rotate{
		GroupID: seq(1, 16), Epoch: 8, PreviousEpoch: 7,
		IssuedAtMs: 1234, Reason: ReasonScheduled,
	}).Encode()
	rev, _ := (Revoke{
		GroupID: seq(1, 16), DeviceID: seq(0x30, 16), Epoch: 9,
		PreviousEpoch: 8, IssuedAtMs: 1234, Reason: ReasonSuspectedLeak,
	}).Encode()
	f.Add(rot, uint8(0))
	f.Add(rev, uint8(1))
	f.Add([]byte{0xff}, uint8(2))
	f.Add([]byte{}, uint8(3))

	f.Fuzz(func(t *testing.T, data []byte, which uint8) {
		switch which % 3 {
		case 0:
			_, _ = DecodeRotate(data)
		case 1:
			_, _ = DecodeRevoke(data)
		case 2:
			_, _ = decodeMap(data)
		}
	})
}
