// Package protocol contains the numeric constants shared by the wire formats:
// message types, error codes, capabilities, platforms and clipboard kinds.
// Field-level structures live in the packages that own their encode/decode
// (handshake, envelope, transfer, ...).
package protocol

import "fmt"

// ProtocolVersion is the only major version understood by necto/1.
const ProtocolVersion = 1

// MessageType is the u16 message type number from protocol.md §6. It is used
// both as Envelope.body_type and as Control.type.
type MessageType uint16

const (
	MsgHello       MessageType = 0x0001
	MsgHelloAck    MessageType = 0x0002
	MsgAuth        MessageType = 0x0003
	MsgAuthOk      MessageType = 0x0004
	MsgPairHello   MessageType = 0x0005
	MsgPairAccept  MessageType = 0x0006
	MsgPairConfirm MessageType = 0x0007
	MsgPairReject  MessageType = 0x0008
	MsgBye         MessageType = 0x0009
	// MsgPairRequest asks a LAN-reachable inviter to issue a one-time pairing
	// invitation. MsgPairOffer carries the resulting necto://pair URI back on
	// the same authenticated, NeedsPairing transport. They are only valid
	// before pairing and make clicking a discovered device start the normal
	// PairHello/PairAccept/PairConfirm flow with its SAS verification intact.
	MsgPairRequest MessageType = 0x000A
	MsgPairOffer   MessageType = 0x000B

	MsgClipPut         MessageType = 0x0010
	MsgClipAck         MessageType = 0x0011
	MsgClipFetch       MessageType = 0x0012
	MsgClipFetchResult MessageType = 0x0013
	MsgChunkFetch      MessageType = 0x0014
	MsgEnvelopeAck     MessageType = 0x001A
	MsgEnvelopeReject  MessageType = 0x001B

	MsgFileOffer  MessageType = 0x0020
	MsgFileAccept MessageType = 0x0021
	// MsgFileChunk is the reserved name from design.md §10.2; chunks travel in
	// BLOB_CHUNK frames as ChunkFrame instead.
	MsgFileChunk  MessageType = 0x0022
	MsgFileDone   MessageType = 0x0023
	MsgFileCancel MessageType = 0x0024

	MsgDevList      MessageType = 0x0030
	MsgPing         MessageType = 0x0031
	MsgPong         MessageType = 0x0032
	MsgPresence     MessageType = 0x0033
	MsgDeliveredAck MessageType = 0x0034
	MsgError        MessageType = 0x0040

	MsgKeyGrant  MessageType = 0x0050
	MsgKeyRotate MessageType = 0x0051
	MsgRevoke    MessageType = 0x0052
	MsgKeyAck    MessageType = 0x0053
	// MsgMemberAdmit is a NAS-local Control message from an already trusted
	// member asking the hub to admit a freshly paired device. It is never
	// forwarded to other devices and is handled only on the NAS.
	MsgMemberAdmit MessageType = 0x0054
	// MsgMemberProfile is a member's self-reported display metadata (name,
	// platform, capabilities). The hub only applies it to the authenticated
	// sender's own member row and broadcasts the updated DevList.
	MsgMemberProfile MessageType = 0x0055

	// MsgClipPin/MsgClipDelete are retired by the multi-group protocol. The
	// constants stay for diagnostics/tests, but Known() rejects them.
	MsgClipPin    MessageType = 0x0060
	MsgClipDelete MessageType = 0x0061
	// MsgItemState is the signed, encrypted item-level pin/unpin/delete/read
	// control message (appendix A.8).
	MsgItemState    MessageType = 0x0062
	MsgManifestExch MessageType = 0x0070
	MsgSyncConflict MessageType = 0x0071

	// P1 notification mirror. Payloads live in core/notify and travel inside
	// signed Envelopes (not Control), so notification text stays encrypted.
	MsgNotifyPut   MessageType = 0x0080
	MsgNotifyReply MessageType = 0x0081

	// P2 folder sync. A file update itself travels as a FileOffer with
	// ModeSync/ModeBackup and the folder metadata fields; delete tombstones
	// use this dedicated signed envelope body.
	MsgFolderDelete MessageType = 0x0090

	// MsgPeerPolicy is an E2EE body carrying one device's per-peer content
	// permissions. It rides the normal envelope queue and is never interpreted
	// by the server.
	MsgPeerPolicy MessageType = 0x00A0
)

// Known reports whether t is a defined message type in this version.
func (t MessageType) Known() bool {
	switch t {
	case MsgHello, MsgHelloAck, MsgAuth, MsgAuthOk,
		MsgPairHello, MsgPairAccept, MsgPairConfirm, MsgPairReject, MsgBye,
		MsgPairRequest, MsgPairOffer,
		MsgClipPut, MsgClipAck, MsgClipFetch, MsgClipFetchResult, MsgChunkFetch,
		MsgEnvelopeAck, MsgEnvelopeReject,
		MsgFileOffer, MsgFileAccept, MsgFileChunk, MsgFileDone, MsgFileCancel,
		MsgDevList, MsgPing, MsgPong, MsgPresence, MsgDeliveredAck, MsgError,
		MsgKeyGrant, MsgKeyRotate, MsgRevoke, MsgKeyAck,
		MsgMemberAdmit, MsgMemberProfile,
		MsgItemState, MsgManifestExch, MsgSyncConflict, MsgNotifyPut, MsgNotifyReply,
		MsgFolderDelete, MsgPeerPolicy:
		return true
	default:
		return false
	}
}

func (t MessageType) String() string {
	switch t {
	case MsgHello:
		return "Hello"
	case MsgHelloAck:
		return "HelloAck"
	case MsgAuth:
		return "Auth"
	case MsgAuthOk:
		return "AuthOk"
	case MsgPairHello:
		return "PairHello"
	case MsgPairAccept:
		return "PairAccept"
	case MsgPairConfirm:
		return "PairConfirm"
	case MsgPairReject:
		return "PairReject"
	case MsgBye:
		return "Bye"
	case MsgPairRequest:
		return "PairRequest"
	case MsgPairOffer:
		return "PairOffer"
	case MsgClipPut:
		return "ClipPut"
	case MsgClipAck:
		return "ClipAck"
	case MsgClipFetch:
		return "ClipFetch"
	case MsgClipFetchResult:
		return "ClipFetchResult"
	case MsgChunkFetch:
		return "ChunkFetch"
	case MsgEnvelopeAck:
		return "EnvelopeAck"
	case MsgEnvelopeReject:
		return "EnvelopeReject"
	case MsgFileOffer:
		return "FileOffer"
	case MsgFileAccept:
		return "FileAccept"
	case MsgFileChunk:
		return "FileChunk"
	case MsgFileDone:
		return "FileDone"
	case MsgFileCancel:
		return "FileCancel"
	case MsgDevList:
		return "DevList"
	case MsgPing:
		return "Ping"
	case MsgPong:
		return "Pong"
	case MsgPresence:
		return "Presence"
	case MsgDeliveredAck:
		return "DeliveredAck"
	case MsgError:
		return "Error"
	case MsgKeyGrant:
		return "KeyGrant"
	case MsgKeyRotate:
		return "KeyRotate"
	case MsgRevoke:
		return "Revoke"
	case MsgKeyAck:
		return "KeyAck"
	case MsgMemberAdmit:
		return "MemberAdmit"
	case MsgMemberProfile:
		return "MemberProfile"
	case MsgClipPin:
		return "ClipPin"
	case MsgClipDelete:
		return "ClipDelete"
	case MsgItemState:
		return "ItemState"
	case MsgManifestExch:
		return "ManifestExchange"
	case MsgSyncConflict:
		return "SyncConflict"
	case MsgFolderDelete:
		return "FolderDelete"
	case MsgPeerPolicy:
		return "PeerPolicy"
	case MsgNotifyPut:
		return "NotifyPut"
	case MsgNotifyReply:
		return "NotifyReply"
	default:
		return fmt.Sprintf("Unknown(0x%04x)", uint16(t))
	}
}

// ErrorCode is a session/handshake or business error number (protocol.md §10).
type ErrorCode uint16

const (
	ErrBadFrame        ErrorCode = 0x0001
	ErrBadVersion      ErrorCode = 0x0002
	ErrBadSig          ErrorCode = 0x0003
	ErrDecrypt         ErrorCode = 0x0004
	ErrNotPaired       ErrorCode = 0x0005
	ErrRevoked         ErrorCode = 0x0006
	ErrTooManyConns    ErrorCode = 0x0007
	ErrRateLimit       ErrorCode = 0x0008
	ErrTimeout         ErrorCode = 0x0009
	ErrInternal        ErrorCode = 0x000A
	ErrUnsupportedType ErrorCode = 0x000B
	ErrBadHS           ErrorCode = 0x000C

	ErrUnknownEpoch    ErrorCode = 0x0100
	ErrNotMember       ErrorCode = 0x0101
	ErrQuota           ErrorCode = 0x0102
	ErrExpired         ErrorCode = 0x0103
	ErrDuplicate       ErrorCode = 0x0104
	ErrInvalidContent  ErrorCode = 0x0105
	ErrUnsupportedKind ErrorCode = 0x0106
	ErrTooLarge        ErrorCode = 0x0107
	ErrTransferAbort   ErrorCode = 0x0108
)

func (c ErrorCode) String() string {
	switch c {
	case ErrBadFrame:
		return "ERR_BAD_FRAME"
	case ErrBadVersion:
		return "ERR_BAD_VERSION"
	case ErrBadSig:
		return "ERR_BAD_SIG"
	case ErrDecrypt:
		return "ERR_DECRYPT"
	case ErrNotPaired:
		return "ERR_NOT_PAIRED"
	case ErrRevoked:
		return "ERR_REVOKED"
	case ErrTooManyConns:
		return "ERR_TOO_MANY_CONNS"
	case ErrRateLimit:
		return "ERR_RATE_LIMIT"
	case ErrTimeout:
		return "ERR_TIMEOUT"
	case ErrInternal:
		return "ERR_INTERNAL"
	case ErrUnsupportedType:
		return "ERR_UNSUPPORTED_TYPE"
	case ErrBadHS:
		return "ERR_BAD_HS"
	case ErrUnknownEpoch:
		return "ERR_UNKNOWN_EPOCH"
	case ErrNotMember:
		return "ERR_NOT_MEMBER"
	case ErrQuota:
		return "ERR_QUOTA"
	case ErrExpired:
		return "ERR_EXPIRED"
	case ErrDuplicate:
		return "ERR_DUPLICATE"
	case ErrInvalidContent:
		return "ERR_INVALID_CONTENT"
	case ErrUnsupportedKind:
		return "ERR_UNSUPPORTED_KIND"
	case ErrTooLarge:
		return "ERR_TOO_LARGE"
	case ErrTransferAbort:
		return "ERR_TRANSFER_ABORT"
	default:
		return fmt.Sprintf("ERR_UNKNOWN(0x%04x)", uint16(c))
	}
}

// Capability is the u64 capability bitmap from protocol.md §9.2.
type Capability uint64

const (
	CapText         Capability = 1 << 0
	CapHTML         Capability = 1 << 1
	CapImagePNG     Capability = 1 << 2
	CapFileDrop     Capability = 1 << 3
	CapRelay        Capability = 1 << 4
	CapManifest     Capability = 1 << 5
	CapLazyFile     Capability = 1 << 6
	CapNotify       Capability = 1 << 7
	CapPin          Capability = 1 << 8
	CapSync         Capability = 1 << 9
	CapCompressZstd Capability = 1 << 10
	// CapContentPolicy advertises user-facing content categories and the
	// directional per-peer permission exchange.
	CapContentPolicy Capability = 1 << 11
	CapExperimental  Capability = 1 << 63
)

// Has reports whether all bits in want are set. Unknown higher bits are ignored
// by Has callers that only ask for known capabilities.
func (c Capability) Has(want Capability) bool { return c&want == want }

// Platform is DeviceInfo.platform (protocol.md §7.7).
type Platform uint8

const (
	PlatformWindows Platform = 0
	PlatformMacOS   Platform = 1
	PlatformLinux   Platform = 2
	PlatformAndroid Platform = 3
	// PlatformServer is the server's temporary bootstrap member. Normal
	// server processes report their host OS (Windows, macOS, or Linux) instead.
	PlatformServer Platform = 4
	PlatformWeb    Platform = 5
)

// ClipKind is ClipPut.kind (protocol.md §7.1).
type ClipKind uint8

const (
	KindText     ClipKind = 0
	KindHTML     ClipKind = 1
	KindRTF      ClipKind = 2
	KindImagePNG ClipKind = 3
	KindFileList ClipKind = 4
	KindBinary   ClipKind = 5
)

// ErrorRetryable reports whether an EnvelopeReject carrying this code
// describes a transient hub condition (storage busy, quota, rate limit) that
// a later resend can overcome. Codes such as NOT_MEMBER, REVOKED or
// INVALID_CONTENT are permanent for the envelope.
func ErrorRetryable(code ErrorCode) bool {
	switch code {
	case ErrInternal, ErrQuota, ErrRateLimit, ErrTimeout, ErrTooManyConns:
		return true
	}
	return false
}

// InlineThreshold is the maximum payload.inline length. Anything larger must
// be stored as a blob before it is referenced by ClipPut.
const InlineThreshold = 256 << 10
