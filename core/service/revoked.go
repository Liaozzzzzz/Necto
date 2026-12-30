package service

import (
	"errors"
	"fmt"

	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/protocol"
)

// ErrRevoked means the hub rejected this device's handshake because its
// membership was revoked. Run returns this error instead of retrying forever.
var ErrRevoked = errors.New("service: this device was revoked from the group")

// IsRevokedError reports whether err carries the hub's ERR_REVOKED handshake
// rejection. Transports wrap the handshake error, so callers must use errors.As
// through the full chain.
func IsRevokedError(err error) bool {
	var remote *handshake.RemoteError
	return errors.As(err, &remote) && remote.Code == protocol.ErrRevoked
}

func wrapRevokedError(err error) error {
	if !IsRevokedError(err) {
		return err
	}
	return fmt.Errorf("%w: %v", ErrRevoked, err)
}
