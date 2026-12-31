// Package service is the device-side sync engine: it owns a device identity,
// persists clipboard events and outbox envelopes locally, connects to the hub
// over the necto/1 WSS binding, and applies decrypted text clips.
package service

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/liaozzzzzz/necto/core/clipboard"
	"github.com/liaozzzzzz/necto/core/codec"
	corecrypto "github.com/liaozzzzzz/necto/core/crypto"
	"github.com/liaozzzzzz/necto/core/envelope"
	"github.com/liaozzzzzz/necto/core/frame"
	"github.com/liaozzzzzz/necto/core/handshake"
	"github.com/liaozzzzzz/necto/core/identity"
	"github.com/liaozzzzzz/necto/core/ids"
	"github.com/liaozzzzzz/necto/core/keygrant"
	"github.com/liaozzzzzz/necto/core/keystore"
	"github.com/liaozzzzzz/necto/core/localstore"
	"github.com/liaozzzzzz/necto/core/protocol"
	quictransport "github.com/liaozzzzzz/necto/core/quic"
	clipsync "github.com/liaozzzzzz/necto/core/sync"
	"github.com/liaozzzzzz/necto/core/transfer"
	"github.com/liaozzzzzz/necto/core/wss"
)

var (
	// ErrMissingKey means the KeyRing has no key for the requested epoch.
	ErrMissingKey = errors.New("service: group key for epoch is not available")
	// ErrNeedsPairing means the hub accepted the handshake but this device is
	// not yet a member and must complete pairing before syncing.
	ErrNeedsPairing = errors.New("service: device needs pairing before sync")
	// ErrInvalidConfig means required service options are malformed.
	ErrInvalidConfig = errors.New("service: invalid configuration")
	// ErrClipboardUnsupported signals that the local platform has no writer
	// for a verified rich clipboard kind. The sender receives AckSkipped.
	ErrClipboardUnsupported = errors.New("service: clipboard content kind is not supported on this platform")
)

// KeyRing returns the group's group_key[epoch]. core/keystore is the production source.
type KeyRing interface {
	GroupKey(groupID []byte, epoch uint32) ([]byte, error)
}

// MapKeyRing is an in-memory KeyRing used by tests and temporary callers. The
// returned key is a copy; callers should wipe it after use.
type MapKeyRing map[uint32][]byte

// MapKeyRing is meant to be built once and then accessed only through its
// methods. A small package-level RW lock covers KeyGrant installation racing
// with PublishText/key verification; callers must not read the map directly
// after sharing the ring.
var mapKeyRingMu sync.RWMutex

// GroupKey implements KeyRing. MapKeyRing is single-group test scaffolding: it
// ignores groupID. Multi-group callers use GroupKeyRing.
func (m MapKeyRing) GroupKey(_ []byte, epoch uint32) ([]byte, error) {
	mapKeyRingMu.RLock()
	defer mapKeyRingMu.RUnlock()
	key, ok := m[epoch]
	if !ok || len(key) != 32 {
		return nil, fmt.Errorf("%w: epoch %d", ErrMissingKey, epoch)
	}
	return append([]byte(nil), key...), nil
}

// InstallGroupKeys adds keys from a received KeyGrant to the in-memory ring.
func (m MapKeyRing) InstallGroupKeys(_ []byte, entries []keygrant.KeyEntry) error {
	mapKeyRingMu.Lock()
	defer mapKeyRingMu.Unlock()
	for _, e := range entries {
		if len(e.Key) != 32 {
			return fmt.Errorf("service: keygrant entry epoch %d has %d-byte key", e.Epoch, len(e.Key))
		}
		m[e.Epoch] = append([]byte(nil), e.Key...)
	}
	return nil
}

// PruneGroupKeysBelow removes in-memory keys for epochs strictly below the
// supplied epoch. It is used after the keystore's age-based cleanup; epochs
// below current-1 are outside the protocol's accepted epoch window.
func (m MapKeyRing) PruneGroupKeysBelow(_ []byte, epoch uint32) {
	mapKeyRingMu.Lock()
	defer mapKeyRingMu.Unlock()
	for keyEpoch, key := range m {
		if keyEpoch >= epoch {
			continue
		}
		clear(key)
		delete(m, keyEpoch)
	}
}

// PruneGroupKeysExcept removes every in-memory key whose epoch is not in keep.
// It lets the in-memory ring follow the keystore's age-based retention: an
// old epoch stays usable until the persisted copy expires, so envelopes and
// ClipAcks sealed under it are still decryptable during the retention window.
func (m MapKeyRing) PruneGroupKeysExcept(_ []byte, keep map[uint32]struct{}) {
	mapKeyRingMu.Lock()
	defer mapKeyRingMu.Unlock()
	for keyEpoch, key := range m {
		if _, ok := keep[keyEpoch]; ok {
			continue
		}
		clear(key)
		delete(m, keyEpoch)
	}
}

// GroupKeyRing is an in-memory per-group KeyRing for tests and multi-group
// runtimes. Keys are indexed by hex(group_id) then epoch.
type GroupKeyRing map[string]map[uint32][]byte

// GroupKey implements KeyRing.
func (m GroupKeyRing) GroupKey(groupID []byte, epoch uint32) ([]byte, error) {
	mapKeyRingMu.RLock()
	defer mapKeyRingMu.RUnlock()
	key, ok := m[hex.EncodeToString(groupID)][epoch]
	if !ok || len(key) != 32 {
		return nil, fmt.Errorf("%w: group %x epoch %d", ErrMissingKey, groupID, epoch)
	}
	return append([]byte(nil), key...), nil
}

// InstallGroupKeys installs keys for one group in the in-memory ring.
func (m GroupKeyRing) InstallGroupKeys(groupID []byte, entries []keygrant.KeyEntry) error {
	mapKeyRingMu.Lock()
	defer mapKeyRingMu.Unlock()
	k := hex.EncodeToString(groupID)
	if m[k] == nil {
		m[k] = map[uint32][]byte{}
	}
	for _, e := range entries {
		if len(e.Key) != 32 {
			return fmt.Errorf("service: keygrant entry epoch %d has %d-byte key", e.Epoch, len(e.Key))
		}
		m[k][e.Epoch] = append([]byte(nil), e.Key...)
	}
	return nil
}

// PruneGroupKeysBelow removes keys for epochs strictly below epoch in one group.
func (m GroupKeyRing) PruneGroupKeysBelow(groupID []byte, epoch uint32) {
	mapKeyRingMu.Lock()
	defer mapKeyRingMu.Unlock()
	k := hex.EncodeToString(groupID)
	for keyEpoch, key := range m[k] {
		if keyEpoch >= epoch {
			continue
		}
		clear(key)
		delete(m[k], keyEpoch)
	}
}

// DeleteGroup forgets every epoch key for one group in this in-memory ring.
func (m GroupKeyRing) DeleteGroup(groupID []byte) {
	mapKeyRingMu.Lock()
	defer mapKeyRingMu.Unlock()
	k := hex.EncodeToString(groupID)
	for epoch, key := range m[k] {
		clear(key)
		delete(m[k], epoch)
	}
	delete(m, k)
}

// PruneGroupKeysExcept keeps only the listed epochs for one group.
func (m GroupKeyRing) PruneGroupKeysExcept(groupID []byte, keep map[uint32]struct{}) {
	mapKeyRingMu.Lock()
	defer mapKeyRingMu.Unlock()
	k := hex.EncodeToString(groupID)
	for keyEpoch, key := range m[k] {
		if _, ok := keep[keyEpoch]; ok {
			continue
		}
		clear(key)
		delete(m[k], keyEpoch)
	}
}

type keyInstaller interface {
	InstallGroupKeys(groupID []byte, entries []keygrant.KeyEntry) error
}

// hubClient is the common API of the WSS and QUIC device transports.
type hubClient interface {
	Result() *handshake.Result
	Close() error
	SendMessage(frame.Message) error
	SendEnvelope([]byte) error
	SendControl(protocol.MessageType, map[uint8]any) error
	SendDeliveredAck([][]byte) error
	SetChunkHandler(func([]byte) error)
	SendChunkFrame([]byte) error
	ReadMessage() (frame.Message, error)
	SetReadDeadline(time.Time) error
}

// transportHeartbeatInterval keeps idle hub connections alive through
// NATs, VPNs and Wi-Fi access points that expire idle flows. It is deliberately
// short: the hub treats a silent connection as offline after a few missed
// beats, so a dead device leaves the online list within seconds. QUIC also
// has its own transport keepalive; this is the equivalent for the WSS fallback.
const transportHeartbeatInterval = 5 * time.Second

type transportPingCloser interface {
	SendTransportPing([]byte) error
	Close() error
}

// startTransportHeartbeat periodically sends a transport PING. A send error
// closes the connection so the blocked reader exits and Run reconnects.
func startTransportHeartbeat(ctx context.Context, client transportPingCloser,
	interval time.Duration, now func() time.Time) func() {
	if interval <= 0 {
		return func() {}
	}
	done := make(chan struct{})
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-done:
				return
			case <-ticker.C:
				var nonce [8]byte
				binary.LittleEndian.PutUint64(nonce[:], uint64(now().UnixNano()))
				if err := client.SendTransportPing(nonce[:]); err != nil {
					_ = client.Close()
					return
				}
			}
		}
	}()
	return func() { close(done) }
}

// HubConfig pins the NAS identity and its transport addresses. URL is the
// WSS fallback; QUICURL, when set, is tried first. A quic:// URL in URL is
// also accepted for direct-QUIC-only configurations.
type HubConfig struct {
	URL           string
	QUICURL       string
	DeviceID      []byte
	Ed25519Public ed25519.PublicKey
	GroupID       []byte
	// Epoch is the epoch used before the first successful handshake. After a
	// handshake the authenticated AuthOk.KeyEpoch becomes authoritative.
	Epoch uint32
}

// Options configures New.
type Options struct {
	Store    *localstore.Store
	Identity *identity.Identity
	Keys     KeyRing
	// KeyStore, when non-nil, persists keys received in KeyGrants to keys.db
	// in addition to updating Keys.
	KeyStore *keystore.Store
	// ChunkStore is the local CAS used for eager file uploads and receiver
	// chunk cache. Nil disables file transfer handling.
	ChunkStore transfer.ChunkStore
	// DownloadDir is where completed incoming files are finalized. Empty
	// disables file transfer handling.
	DownloadDir string
	// AutoAcceptFiles accepts FileOffers immediately. Desktop callers usually
	// pass file.auto_accept from config.
	AutoAcceptFiles bool
	// AutoApplyMaxAge bounds automatic clipboard write-back for remote clips.
	// Older backlog items are still stored in history and acked as stored but
	// are not written to the system clipboard. Zero applies everything.
	AutoApplyMaxAge time.Duration
	// MaxConcurrentIncomingFiles bounds how many incoming file transfers may
	// fetch chunks at once. Further transfers are accepted and wait in a FIFO
	// queue until a slot frees. Zero means unlimited.
	MaxConcurrentIncomingFiles int
	// MaxConcurrentOutgoingFiles bounds how many outgoing group-copy
	// dispatches may run at once. Zero means unlimited.
	MaxConcurrentOutgoingFiles int
	// MaxFileBytes bounds one accepted incoming file when positive.
	MaxFileBytes int64
	// UploadPolicy selects when encrypted file chunks are uploaded: "eager"
	// (before FileOffer) or "lazy" (after the receiver accepts). Empty selects
	// eager.
	UploadPolicy string
	// FileRetryInterval drives lazy upload retries and receiver ChunkFetch
	// recovery. Zero selects 2 s.
	FileRetryInterval time.Duration
	// FileRetryCount bounds automatic re-offers for a failed file recipient.
	// Zero disables automatic retries.
	FileRetryCount int
	// FileTargetTTL is the sliding no-progress window after which a
	// pending/sending target becomes terminal failed(reason=expired). Zero
	// selects the 24h shared default.
	FileTargetTTL time.Duration
	Hub           HubConfig
	// DeviceName is the display name announced to the hub in MemberProfile.
	// Empty skips the announcement (embedded callers and unit tests).
	DeviceName string
	// Platform is the protocol platform id (0 Windows, 1 macOS, 2 Linux,
	// 4 NAS, 5 Web). Zero is valid Windows, so OS callers set it explicitly.
	Platform uint8
	// Capabilities is announced in MemberProfile. Zero selects
	// wss.DefaultCapabilities.
	Capabilities uint64
	// ApplyText writes a remote text to the local system clipboard. On error
	// the event is stored with apply_state=new and can be retried manually.
	ApplyText func(ctx context.Context, text string) error
	// ApplyClip applies a verified non-text ClipPut (HTML, RTF or PNG inline
	// payload). Nil makes such events skipped with a clear ClipAck reason.
	ApplyClip func(ctx context.Context, clip clipboard.ClipPut) error
	// ApplyFileList writes a verified file-list ClipPut to the local OS
	// clipboard after every referenced transfer has finished downloading.
	ApplyFileList func(ctx context.Context, clip clipboard.ClipPut, files []string) error
	// OnBlobProgress reports upload/download progress for >256 KiB rich
	// clipboard payloads. It may be called from any goroutine and must not
	// block. Cancellation is driven by the ctx passed to the publish method;
	// MaxBlobBytes is the per-object quota (zero selects 64 MiB).
	OnBlobProgress func(done, total int64)
	MaxBlobBytes   int64
	// OnEvent is invoked after a newly accepted remote event is stored (and
	// applied, when ApplyText succeeded). It runs on the sync goroutine.
	OnEvent func(localstore.Event)
	// OnDeliveryChanged runs after a per-recipient delivery state changes.
	// It runs on the sync goroutine and must not block.
	OnDeliveryChanged func()
	// OnClipControl runs after a remote ClipPin/ClipDelete changes local
	// history. It must not block.
	OnClipControl func()
	// OnPeersChanged runs after a DevList changes the peer availability view
	// or when the hub connection goes up/down. It must not block.
	OnPeersChanged func()
	// OnSelfRevoked is invoked (on its own goroutine) when a server-less LAN
	// group member directly tells this device it was removed. Server-backed
	// groups learn this from the hub instead.
	OnSelfRevoked func()
	// OnConnectionChanged reports every successful hub connection and every
	// failed connection attempt. Error is empty for a connected event. It is
	// intended for local diagnostics; it runs on the sync goroutine and must
	// not block.
	OnConnectionChanged func(ConnectionEvent)
	// OnTransferChanged runs after durable file-transfer state is written. It
	// may be called from sync or file-receive goroutines and must not block.
	OnTransferChanged func()
	// OnNotification runs for a verified NotifyPut envelope (P1 notification
	// mirror). It runs on the sync goroutine and must not block.
	OnNotification func(IncomingNotification)
	// OnNotificationReply runs for a verified NotifyReply envelope.
	OnNotificationReply func(IncomingNotificationReply)
	// LazyFileClipboard defers the transfer of file-list clipboard entries
	// until the receiving user actually pastes/materializes them. When true,
	// OnLazyFileList must install an OS-level promise (or equivalent) and
	// MaterializeFileList is called on paste to fetch the bytes.
	LazyFileClipboard bool
	// OnLazyFileList is invoked for a verified file-list ClipPut when
	// LazyFileClipboard is enabled. The service has already stored the event
	// and answers the sender once this callback succeeds.
	OnLazyFileList func(ctx context.Context, eventID string, entries []LazyFileListEntry) error
	Now            func() time.Time
	Rand           io.Reader
	Logger         *slog.Logger
	// RetryMin/RetryMax bound the reconnect backoff. Zero selects 1 s / 5 min.
	RetryMin time.Duration
	RetryMax time.Duration
	// KeyEpochRetentionDays removes old epoch keys from keys.db and the
	// in-memory KeyRing after this many days. Zero selects the config default
	// (30 days); a negative value disables cleanup.
	KeyEpochRetentionDays int
	// RotateIntervalDays enables automatic epoch rotation after this many days.
	// Only Go desktop/CLI members participate in leader election. Zero disables
	// scheduled rotation (the configured production default is 90 days).
	RotateIntervalDays int
	// KeyGrantRetryInterval is how often pending outgoing KeyGrants are
	// retried until the recipient's KeyAck receipt arrives. Zero selects 30 s.
	KeyGrantRetryInterval time.Duration
	// DeliveryRetryInterval is the base backoff for resending clipboard events
	// that still have a recipient without an application-level ClipAck. Zero
	// selects 30 s.
	DeliveryRetryInterval time.Duration
	// RelayListener makes this member reachable through the NAS relay path.
	// It is opt-in so transient CLI/admin sessions do not keep an extra QUIC
	// connection open.
	RelayListener bool
	// Folders configures folder-sync scopes. Each folder has a stable 16-byte
	// id shared by its peers, a local directory, and a mode (sync/backup).
	Folders []FolderOptions
	// FolderInterval controls how often local folders are rescanned for
	// changes. Zero selects 5 seconds.
	FolderInterval time.Duration
	// TrashDays is how long recycle-bin file versions are retained. Zero
	// selects 7 days. VersionRetentionDays applies to non-trashed versions;
	// zero selects 30 days.
	TrashDays            int
	VersionRetentionDays int
	OnFoldersChanged     func()
	// LANAvailable reports whether a LAN route is likely for at least one of
	// the supplied recipients. When set, freshly queued clipboard content is
	// held briefly for the LAN path before the server relay flushes it. A
	// successful direct delivery marks all deliveries terminal and the held
	// outbox row is pruned without ever being uploaded to the server.
	LANAvailable func([][]byte) bool
	// LANFileEndpoint returns a discovered, identity-pinned LAN endpoint for
	// one peer, or "" when no direct route is currently known. It never
	// returns a relay endpoint.
	LANFileEndpoint func(peerID []byte) string
	// SpoolCanAdmit reports whether the local transfer spool can admit the
	// projected missing ciphertext bytes for a new FileOffer. False makes the
	// receiver answer FileAccept(false, reason="storage_full"); nil disables
	// the capacity gate for embedders that do not expose spool accounting.
	SpoolCanAdmit func(requiredBytes int64) bool
}

// Service is one device's persistent sync runtime.
type Service struct {
	store                *localstore.Store
	identity             *identity.Identity
	keys                 KeyRing
	keyStore             *keystore.Store
	hub                  HubConfig
	apply                func(context.Context, string) error
	applyClip            func(context.Context, clipboard.ClipPut) error
	applyFileList        func(context.Context, clipboard.ClipPut, []string) error
	onBlobProgress       func(done, total int64)
	maxBlobBytes         int64
	onEvent              func(localstore.Event)
	onDeliveryChanged    func()
	onClipControl        func()
	onPeersChanged       func()
	onSelfRevoked        func()
	onConnectionChanged  func(ConnectionEvent)
	onTransferChanged    func()
	onNotification       func(IncomingNotification)
	onNotificationReply  func(IncomingNotificationReply)
	lazyFileClipboard    bool
	onLazyFileList       func(context.Context, string, []LazyFileListEntry) error
	now                  func() time.Time
	random               io.Reader
	logger               *slog.Logger
	guard                *clipsync.DurableGuard
	retryMin             time.Duration
	retryMax             time.Duration
	keyRetentionDays     int
	rotateIntervalDays   int
	autoRotateMu         sync.Mutex
	keyGrantRetry        time.Duration
	keyGrantRetryMu      sync.Mutex
	deliveryRetry        time.Duration
	deliveryRetryMu      sync.Mutex
	relayListener        bool
	folders              map[string]*folderRuntime
	folderInterval       time.Duration
	trashDays            int
	versionRetentionDays int
	onFoldersChanged     func()
	lanAvailable         func([][]byte) bool
	lanFileEndpoint      func([]byte) string
	spoolCanAdmit        func(int64) bool
	fileListMu           sync.Mutex
	pendingFileLists     map[string]*pendingFileList
	pendingBlobClips     map[string]*pendingBlobClip
	uploadPolicy         string
	fileRetry            time.Duration
	fileRetryCount       int
	fileTargetTTL        time.Duration
	outgoingLimiter      *outgoingFileLimiter
	maxIncomingFileBytes int64

	mu                     sync.Mutex
	client                 hubClient
	transport              string
	connected              bool
	epoch                  uint32
	lastErr                string
	revoked                bool
	closed                 bool
	membersSynced          bool
	onlinePeers            map[string]bool
	directOnlinePeers      map[string]bool
	deliveryRoutesMu       sync.Mutex
	deliveryRoutes         map[string]string
	directClients          map[string]map[hubClient]struct{}
	relayClients           map[hubClient]struct{}
	catchUpEnabled         bool
	connectionStartedMs    int64
	hubEpoch               uint32
	hubEpochCh             chan struct{}
	deviceName             string
	platform               uint8
	capabilities           uint64
	pair                   *pairState
	reconnectPausedUntilMs int64
	reconnectWake          chan struct{}
	ledgerPruneMu          sync.Mutex
	lastLedgerPruneMs      int64

	chunks          transfer.ChunkStore
	downloadDir     string
	autoAcceptFiles bool
	filesMu         sync.Mutex
	itemStateMu     sync.Mutex
	clipIngestMu    sync.Mutex
	incomingFiles   map[string]*incomingFile
	outgoingFiles   map[string]*outgoingFile
	lanTransfers    map[string]*lanTransfer
	memoryFileKeys  map[string][]byte
	// The incoming file queue bounds concurrent chunk downloads. Both fields
	// are guarded by filesMu.
	incomingQueue          []string
	maxConcurrentIncoming  int
	autoApplyMaxAge        time.Duration
	staleFileListTransfers map[string]int64

	flushMu sync.Mutex

	groupsMu sync.RWMutex
	groups   map[string]*GroupContext
}

// Status is the safe-to-display connection state.
type Status struct {
	Connected              bool
	Transport              string
	LastError              string
	Epoch                  uint32
	Revoked                bool
	ReconnectPausedUntilMs int64
}

// ConnectionEvent is the diagnostic outcome of one hub connection attempt.
// Transport is "wss" or "quic" when a connection was established.
type ConnectionEvent struct {
	Connected bool
	Transport string
	Error     string
}

// inboundQueue lets the transport reader run independently from frame
// handling. A handler may block while acknowledging a frame (for example when
// the peer's read loop is itself blocked on a large queued write). Dropping
// the reader in that case stalls both flow-control windows permanently.
type inboundQueue struct {
	mu     sync.Mutex
	cond   *sync.Cond
	items  []func() error
	closed bool
}

func newInboundQueue() *inboundQueue {
	q := &inboundQueue{}
	q.cond = sync.NewCond(&q.mu)
	return q
}

func (q *inboundQueue) push(fn func() error) {
	q.mu.Lock()
	if !q.closed {
		q.items = append(q.items, fn)
		q.cond.Signal()
	}
	q.mu.Unlock()
}

func (q *inboundQueue) pop() (func() error, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for len(q.items) == 0 && !q.closed {
		q.cond.Wait()
	}
	if len(q.items) == 0 {
		return nil, false
	}
	fn := q.items[0]
	q.items[0] = nil
	q.items = q.items[1:]
	return fn, true
}

func (q *inboundQueue) close() {
	q.mu.Lock()
	q.closed = true
	q.items = nil
	q.cond.Broadcast()
	q.mu.Unlock()
}

// New validates options, binds the derived device id into localstore and
// constructs the durable loop guard. It does not connect until Run is called.
func New(ctx context.Context, opts Options) (*Service, error) {
	if opts.Store == nil || opts.Identity == nil || opts.Keys == nil {
		return nil, fmt.Errorf("%w: store, identity and keys are required", ErrInvalidConfig)
	}
	if err := opts.Identity.Validate(); err != nil {
		return nil, fmt.Errorf("%w: identity: %v", ErrInvalidConfig, err)
	}
	wssURL, quicURL := opts.Hub.URL, opts.Hub.QUICURL
	if strings.HasPrefix(wssURL, "quic://") {
		if quicURL == "" {
			quicURL = wssURL
		}
		wssURL = ""
	}
	opts.Hub.URL, opts.Hub.QUICURL = wssURL, quicURL
	hasHub := wssURL != "" || quicURL != "" || len(opts.Hub.DeviceID) != 0 ||
		len(opts.Hub.Ed25519Public) != 0
	if hasHub {
		if (wssURL == "" && quicURL == "") || len(opts.Hub.DeviceID) != ids.DeviceIDSize ||
			len(opts.Hub.Ed25519Public) != ed25519.PublicKeySize ||
			len(opts.Hub.GroupID) != ids.GroupIDSize {
			return nil, fmt.Errorf("%w: malformed hub config", ErrInvalidConfig)
		}
		derived, err := ids.DeviceID(opts.Hub.Ed25519Public)
		if err != nil || !bytes.Equal(derived, opts.Hub.DeviceID) {
			return nil, fmt.Errorf("%w: hub device_id does not derive from its Ed25519 key", ErrInvalidConfig)
		}
	}
	if _, err := opts.Store.BindDeviceID(ctx, opts.Identity.DeviceID); err != nil {
		return nil, fmt.Errorf("service: bind local device id: %w", err)
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	random := opts.Rand
	if random == nil {
		random = rand.Reader
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	retryMin := opts.RetryMin
	if retryMin <= 0 {
		retryMin = time.Second
	}
	retryMax := opts.RetryMax
	if retryMax <= 0 {
		retryMax = 5 * time.Minute
	}
	if retryMax < retryMin {
		retryMax = retryMin
	}
	keyRetentionDays := opts.KeyEpochRetentionDays
	if keyRetentionDays == 0 {
		keyRetentionDays = 30
	}
	keyGrantRetry := opts.KeyGrantRetryInterval
	if keyGrantRetry <= 0 {
		keyGrantRetry = 30 * time.Second
	}
	deliveryRetry := opts.DeliveryRetryInterval
	if deliveryRetry <= 0 {
		deliveryRetry = 30 * time.Second
	}
	uploadPolicy := strings.ToLower(strings.TrimSpace(opts.UploadPolicy))
	if uploadPolicy == "" {
		uploadPolicy = "eager"
	}
	if uploadPolicy != "eager" && uploadPolicy != "lazy" {
		return nil, fmt.Errorf("%w: unknown upload policy %q", ErrInvalidConfig, opts.UploadPolicy)
	}
	fileRetry := opts.FileRetryInterval
	if fileRetry <= 0 {
		fileRetry = 2 * time.Second
	}
	fileTargetTTL := opts.FileTargetTTL
	if fileTargetTTL <= 0 {
		fileTargetTTL = 24 * time.Hour
	}
	maxBlobBytes := opts.MaxBlobBytes
	if maxBlobBytes == 0 {
		maxBlobBytes = 64 << 20
	}
	capabilities := opts.Capabilities
	if capabilities == 0 {
		capabilities = wss.DefaultCapabilities
	}
	folders, err := buildFolderRuntimes(opts.Folders)
	if err != nil {
		return nil, err
	}
	folderInterval := opts.FolderInterval
	if folderInterval <= 0 {
		folderInterval = 5 * time.Second
	}
	trashDays := opts.TrashDays
	if trashDays == 0 {
		trashDays = 7
	}
	versionRetentionDays := opts.VersionRetentionDays
	if versionRetentionDays == 0 {
		versionRetentionDays = 30
	}
	guard, err := clipsync.NewDurableGuard(clipsync.DurableGuardOptions{
		SelfDeviceID: opts.Identity.DeviceID,
		Store:        opts.Store,
		Now:          func() int64 { return now().UnixMilli() },
	})
	if err != nil {
		return nil, fmt.Errorf("service: create durable guard: %w", err)
	}
	svc := &Service{
		store: opts.Store, identity: opts.Identity, keys: opts.Keys, keyStore: opts.KeyStore,
		chunks: opts.ChunkStore, downloadDir: opts.DownloadDir, autoAcceptFiles: opts.AutoAcceptFiles,
		uploadPolicy: uploadPolicy, fileRetry: fileRetry, fileRetryCount: opts.FileRetryCount,
		fileTargetTTL:   fileTargetTTL,
		autoApplyMaxAge: opts.AutoApplyMaxAge, maxConcurrentIncoming: opts.MaxConcurrentIncomingFiles,
		outgoingLimiter:        newOutgoingFileLimiter(opts.MaxConcurrentOutgoingFiles),
		maxIncomingFileBytes:   opts.MaxFileBytes,
		staleFileListTransfers: make(map[string]int64),
		incomingFiles:          make(map[string]*incomingFile), outgoingFiles: make(map[string]*outgoingFile),
		hub: opts.Hub, apply: opts.ApplyText, onEvent: opts.OnEvent,
		onDeliveryChanged: opts.OnDeliveryChanged, onClipControl: opts.OnClipControl,
		applyClip:      opts.ApplyClip,
		applyFileList:  opts.ApplyFileList,
		onBlobProgress: opts.OnBlobProgress,
		maxBlobBytes:   maxBlobBytes,
		onPeersChanged: opts.OnPeersChanged, onSelfRevoked: opts.OnSelfRevoked,
		onTransferChanged:   opts.OnTransferChanged,
		onConnectionChanged: opts.OnConnectionChanged,
		onNotification:      opts.OnNotification, onNotificationReply: opts.OnNotificationReply,
		lazyFileClipboard: opts.LazyFileClipboard, onLazyFileList: opts.OnLazyFileList,
		now: now, random: random, logger: logger, guard: guard,
		retryMin: retryMin, retryMax: retryMax, epoch: opts.Hub.Epoch,
		keyRetentionDays:     keyRetentionDays,
		rotateIntervalDays:   opts.RotateIntervalDays,
		keyGrantRetry:        keyGrantRetry,
		deliveryRetry:        deliveryRetry,
		relayListener:        opts.RelayListener,
		folders:              folders,
		folderInterval:       folderInterval,
		trashDays:            trashDays,
		versionRetentionDays: versionRetentionDays,
		onFoldersChanged:     opts.OnFoldersChanged,
		lanAvailable:         opts.LANAvailable,
		lanFileEndpoint:      opts.LANFileEndpoint,
		spoolCanAdmit:        opts.SpoolCanAdmit,
		onlinePeers:          make(map[string]bool),
		directOnlinePeers:    make(map[string]bool),
		catchUpEnabled:       true,
		hubEpochCh:           make(chan struct{}),
		reconnectWake:        make(chan struct{}),
		deviceName:           strings.TrimSpace(opts.DeviceName), platform: opts.Platform,
		capabilities: capabilities,
		pair:         newPairState(),
		groups:       make(map[string]*GroupContext),
	}
	if err := svc.ensureSharedGroupFromConfig(ctx); err != nil {
		return nil, err
	}
	if err := svc.refreshGroups(ctx); err != nil {
		return nil, fmt.Errorf("service: load groups: %w", err)
	}
	if len(svc.hub.GroupID) != 16 {
		if g, ok, err := svc.store.SharedGroup(ctx, false); err != nil {
			return nil, err
		} else if ok {
			svc.hub.GroupID = append([]byte(nil), g.GroupID...)
			if svc.hub.URL == "" {
				svc.hub.URL = g.HubURL
				svc.hub.QUICURL = g.HubQUICURL
				svc.hub.DeviceID = append([]byte(nil), g.HubDeviceID...)
				svc.hub.Ed25519Public = append([]byte(nil), g.HubIDPub...)
			}
		}
	}
	// A device paired over the LAN while the NAS was unreachable is admitted on
	// the next hub connection. Loading the durable queue here keeps that
	// promise across restarts.
	pending, err := svc.store.ListPendingAdmits(ctx)
	if err != nil {
		return nil, fmt.Errorf("service: load pending member admits: %w", err)
	}
	for _, item := range pending {
		svc.pair.pendingAdmits[string(item.DeviceID)] = pendingAdmitFields(item)
	}
	return svc, nil
}

// SetDownloadDir changes where completed incoming files are finalized. Active
// receivers keep their in-memory state; the next finalize uses the new path.
func (s *Service) SetDownloadDir(dir string) {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return
	}
	s.filesMu.Lock()
	s.downloadDir = dir
	s.filesMu.Unlock()
}

func (s *Service) currentDownloadDir() string {
	s.filesMu.Lock()
	defer s.filesMu.Unlock()
	return s.downloadDir
}

// SetAutoApplyMaxAge changes the stale-clipboard threshold for future
// envelopes. Zero restores always-apply behaviour.
func (s *Service) SetAutoApplyMaxAge(age time.Duration) {
	if age < 0 {
		age = 0
	}
	s.mu.Lock()
	s.autoApplyMaxAge = age
	s.mu.Unlock()
}

func (s *Service) clipAutoApplyAllowed(createdAtMs int64) bool {
	s.mu.Lock()
	age := s.autoApplyMaxAge
	s.mu.Unlock()
	if age <= 0 || createdAtMs <= 0 {
		return true
	}
	return s.now().UnixMilli()-createdAtMs <= age.Milliseconds()
}

const staleClipReason = "stale clipboard backlog; stored to history only"

// SetMaxConcurrentIncomingFiles changes the simultaneous incoming-file limit
// and immediately starts queued transfers when the new limit allows it.
func (s *Service) SetMaxConcurrentIncomingFiles(limit int) {
	if limit < 0 {
		limit = 0
	}
	s.filesMu.Lock()
	s.maxConcurrentIncoming = limit
	hasQueued := len(s.incomingQueue) > 0
	s.filesMu.Unlock()
	if hasQueued {
		go s.pumpIncomingQueue(context.Background())
	}
}

// SetMaxConcurrentOutgoingFiles changes the simultaneous outgoing file-copy
// limit. Waiters wake immediately when the limit is raised.
func (s *Service) SetMaxConcurrentOutgoingFiles(limit int) {
	if s.outgoingLimiter == nil {
		s.outgoingLimiter = newOutgoingFileLimiter(limit)
		return
	}
	s.outgoingLimiter.setLimit(limit)
}

// SetUploadPolicy changes the default hub upload strategy for future file
// sends. LAN-first routing is unchanged; eager/lazy only applies after a hub
// target is chosen.
func (s *Service) SetUploadPolicy(policy string) error {
	normalized := strings.ToLower(strings.TrimSpace(policy))
	if normalized != "eager" && normalized != "lazy" {
		return fmt.Errorf("unknown upload policy %q", policy)
	}
	s.filesMu.Lock()
	s.uploadPolicy = normalized
	s.filesMu.Unlock()
	return nil
}

// SetAutoAcceptFiles changes whether incoming drop-mode FileOffers are
// accepted automatically.
func (s *Service) SetAutoAcceptFiles(enabled bool) {
	s.filesMu.Lock()
	s.autoAcceptFiles = enabled
	s.filesMu.Unlock()
}

// SetMaxFileBytes changes the maximum accepted incoming file size. Zero
// disables the limit.
func (s *Service) SetMaxFileBytes(limit int64) {
	if limit < 0 {
		limit = 0
	}
	s.filesMu.Lock()
	s.maxIncomingFileBytes = limit
	s.filesMu.Unlock()
}

// Status returns a snapshot of the connection state.
func (s *Service) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	return Status{
		Connected: s.connected, Transport: s.transport, LastError: s.lastErr,
		Epoch: s.epoch, Revoked: s.revoked,
		ReconnectPausedUntilMs: s.reconnectPausedUntilMs,
	}
}

// Capabilities returns the local direct-peer capability bits advertised in a
// LAN handshake.
func (s *Service) Capabilities() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.capabilities
}

// DeviceID returns a copy of this device's protocol DeviceId.
func (s *Service) DeviceID() []byte { return append([]byte(nil), s.identity.DeviceID...) }

// MembersSynced reports whether a full DevList has been applied since the
// current connection was established. Rotation refuses to run without it so it
// cannot omit a member from the new epoch's KeyGrants.
func (s *Service) MembersSynced() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.membersSynced
}

// OnlineDevices returns the last DevList availability for remote members.
// Unknown members default to offline. The local device is not included.
func (s *Service) OnlineDevices() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]bool, len(s.onlinePeers))
	for id, online := range s.onlinePeers {
		out[id] = online
	}
	return out
}

// PublishText stores a local clipboard capture and a durable outbox envelope.
// If the hub is reachable the envelope is sent immediately; otherwise it stays
// queued until Run connects. A nil return with a queued envelope is not a
// network error.
func (s *Service) PublishText(ctx context.Context, text string) (localstore.Event, error) {
	var out localstore.Event
	if text == "" {
		return out, errors.New("service: empty clipboard text")
	}
	nowMs := s.now().UnixMilli()
	ev, err := s.store.InsertText(ctx, text, nowMs)
	if err != nil {
		return out, err
	}
	if err := s.PublishCaptured(ctx, ev, text); err != nil {
		return ev, err
	}
	return ev, nil
}

// PublishCaptured enqueues an already stored local event for delivery. The
// desktop watcher needs this variant because it inserts the event first for
// local history and must not create a second copy when sync is enabled.
func (s *Service) PublishCaptured(ctx context.Context, ev localstore.Event, text string) error {
	if text == "" {
		return errors.New("service: empty clipboard text")
	}
	if len([]byte(text)) > protocol.InlineThreshold {
		preview := ev.Preview
		if preview == "" {
			preview = clipsync.PreviewText([]byte(text), clipboard.MaxPreviewRunes)
		}
		if len([]rune(preview)) > clipboard.MaxPreviewRunes {
			preview = string([]rune(preview)[:clipboard.MaxPreviewRunes])
		}
		return s.publishCapturedBlob(ctx, ev, CapturedClip{
			Kind: protocol.KindText, Payload: []byte(text), Preview: &preview,
		})
	}
	u, err := uuid.Parse(ev.ID)
	if err != nil {
		return fmt.Errorf("service: parse local event id: %w", err)
	}
	createdAt := ev.CreatedAtMs
	if createdAt <= 0 {
		createdAt = s.now().UnixMilli()
	}
	clip, err := clipsync.NewTextClipPut(s.identity.DeviceID, u[:], []byte(text), createdAt,
		clipsync.TextClipOptions{Seq: ev.Seq, OriginID: eventOriginID(ev)})
	if err != nil {
		return err
	}
	return s.publishClip(ctx, ev, u[:], clip)
}

// eventOriginID returns the item origin_id of a locally stored event, falling
// back to the local event id when origin_id is absent or malformed.
func eventOriginID(ev localstore.Event) []byte {
	if raw, err := hex.DecodeString(ev.OriginID); err == nil && len(raw) == 16 {
		return raw
	}
	if u, err := uuid.Parse(ev.ID); err == nil {
		return append([]byte(nil), u[:]...)
	}
	return nil
}

func (s *Service) publishClip(ctx context.Context, ev localstore.Event, eventID []byte, clip clipboard.ClipPut) error {
	return s.publishClipVariants(ctx, ev, eventID, clip, nil)
}

// publishClipVariants fans one logical item out to every active group. A
// variant lets a content type (currently blob/file-list clips) supply a
// group-key-specific manifest while keeping the same item identity and
// content_id in every copy.
func (s *Service) publishClipVariants(ctx context.Context, ev localstore.Event, eventID []byte, clip clipboard.ClipPut, variants map[string]clipboard.ClipPut) error {
	nowMs := s.now().UnixMilli()
	if len(clip.OriginID) != ids.GroupIDSize {
		clip.OriginID = append([]byte(nil), eventID...)
	}
	// Refresh memberships so a group added after Service.New (pairing, fake
	// groups in tests) participates in the very next fan-out.
	if err := s.refreshGroups(ctx); err != nil {
		return err
	}
	groups := s.activeGroupContexts()
	if len(groups) == 0 {
		return nil
	}
	if _, err := s.store.GetItem(ctx, clip.Origin, clip.OriginID); err != nil {
		if errors.Is(err, localstore.ErrNotFound) {
			if err := s.store.CreateItem(ctx, localstore.Item{
				OriginDevice: clip.Origin, OriginID: clip.OriginID, EventID: eventID,
				ContentID: clip.ContentID, CreatedAtMs: clip.CreatedAtMs,
			}); err != nil && !errors.Is(err, localstore.ErrItemExists) {
				return err
			}
		} else {
			return err
		}
	}
	rejectedChanged := false
	expiresAt := nowMs + clipDeliveryTTLMs
	for _, gc := range groups {
		if gc.Kind == localstore.GroupLocalPair && gc.State != localstore.GroupActive {
			continue
		}
		baseClip := clip
		if variants != nil {
			variant, ok := variants[string(gc.ID)]
			if !ok {
				continue
			}
			baseClip = variant
		}
		contentType := clipContentType(baseClip)
		epoch, key, err := s.keyForGroupSend(gc)
		if err != nil {
			// A shared group without a usable key must not stop other groups.
			if gc.Kind == localstore.GroupShared {
				s.logger.Debug("shared group has no send key; skipping fan-out", "error", err)
			}
			continue
		}
		recipients := make([][]byte, 0, len(gc.Members))
		blocked := make(map[string][][]byte)
		for _, member := range gc.Members {
			if member.State != localstore.PeerActive || bytes.Equal(member.DeviceID, s.identity.DeviceID) {
				continue
			}
			allowed, reason, permErr := s.contentSendAllowed(ctx, member.DeviceID, contentType)
			if permErr != nil {
				return permErr
			}
			if !allowed {
				blocked[reason] = append(blocked[reason], append([]byte(nil), member.DeviceID...))
				continue
			}
			recipients = append(recipients, append([]byte(nil), member.DeviceID...))
		}
		if len(blocked) > 0 {
			rejectMsgID, idErr := ids.NewMsgID(nowMs)
			if idErr != nil {
				return fmt.Errorf("service: generate rejected-delivery id: %w", idErr)
			}
			for reason, blockedPeers := range blocked {
				if _, err := s.store.InsertRejectedDeliveries(ctx, gc.ID, eventID, rejectMsgID, blockedPeers,
					reason, nowMs, expiresAt); err != nil {
					return err
				}
				rejectedChanged = true
			}
		}
		if len(recipients) == 0 {
			continue
		}
		seq, seqErr := s.store.NextGroupSeq(ctx, gc.ID)
		if seqErr != nil {
			return seqErr
		}
		// One logical copy per group, addressed to all permitted recipients.
		// Per-recipient delivery rows still drive acks and LAN-first routing.
		groupClip := baseClip
		groupClip.Seq = seq
		backlog := false
		for _, recipient := range recipients {
			if s.shouldMarkBacklog(recipient) {
				backlog = true
				break
			}
		}
		if !bytes.Equal(groupClip.Origin, s.identity.DeviceID) {
			corecrypto.Wipe(key)
			return fmt.Errorf("service: clip origin does not match signing identity")
		}
		body, encodeErr := groupClip.Encode()
		if encodeErr != nil {
			corecrypto.Wipe(key)
			return encodeErr
		}
		env, sealErr := s.sealForGroup(gc, groupSealSpec{
			Epoch: epoch, Key: key, Recipients: recipients,
			BodyType: protocol.MsgClipPut, TTLMs: uint64(clipDeliveryTTLMs),
			Backlog: backlog, SentAtMs: nowMs, Body: body,
		})
		corecrypto.Wipe(key)
		if sealErr != nil {
			return sealErr
		}
		payload, encodeErr := env.Encode()
		if encodeErr != nil {
			return encodeErr
		}
		outbox := localstore.OutboxEntry{
			MsgID: append([]byte(nil), env.MsgID...), GroupID: append([]byte(nil), gc.ID...), Kind: "clip",
			Recipients: len(recipients), Payload: payload, CreatedAtMs: nowMs, ExpiresAtMs: expiresAt,
		}
		if gc.Kind == localstore.GroupShared && s.lanAvailable != nil && s.lanAvailable(recipients) {
			holdUntil := nowMs + lanRelayFallbackDelay.Milliseconds()
			outbox.NextTryMs = &holdUntil
		}
		if err := s.store.EnqueueOutboxWithDeliveries(ctx, outbox, eventID, recipients,
			nowMs+s.deliveryRetry.Milliseconds(), expiresAt); err != nil {
			return err
		}
		// The initiating device records the fan-out group at enqueue time,
		// without waiting for any acknowledgement.
		if _, err := s.store.AddItemGroup(ctx, clip.Origin, clip.OriginID, gc.ID, nowMs); err != nil {
			return err
		}
	}
	if rejectedChanged && s.onDeliveryChanged != nil {
		s.onDeliveryChanged()
	}
	if err := s.flushOutbox(ctx); err != nil {
		s.logger.Debug("clip queued; immediate send deferred", "error", err)
	}
	s.flushLocalOutbox(ctx)
	return nil
}

// clipDeliveryTTLMs is the copy TTL from creation time.
const clipDeliveryTTLMs int64 = clipDeliveryRetryTTLMs

func (s *Service) keyForGroupSend(gc *GroupContext) (uint32, []byte, error) {
	epoch := gc.Epoch
	if gc.Kind == localstore.GroupLocalPair {
		epoch = 1
	}
	key, err := s.keys.GroupKey(gc.ID, epoch)
	if err != nil {
		return 0, nil, err
	}
	if len(key) != 32 {
		return 0, nil, fmt.Errorf("service: group key for %x epoch %d is %d bytes", gc.ID, epoch, len(key))
	}
	return epoch, key, nil
}

// lanRelayFallbackDelay is the time the LAN route gets to complete before the
// server path is allowed to receive a freshly queued clipboard envelope. The
// desktop keeps sending attempts on its own LAN worker; this hold implements
// the "LAN first, server only on failure" ordering without parallel uploads.
const lanRelayFallbackDelay = 10 * time.Second

func (s *Service) keyForSend(groupID []byte) (uint32, []byte, error) {
	s.mu.Lock()
	epoch := s.epoch
	s.mu.Unlock()
	key, err := s.keys.GroupKey(groupID, epoch)
	if err != nil {
		return 0, nil, err
	}
	if len(key) != 32 {
		return 0, nil, fmt.Errorf("service: group key for epoch %d is %d bytes", epoch, len(key))
	}
	return epoch, key, nil
}

// outboxSendWindow bounds how many envelopes this connection has sent but not
// yet had acknowledged at the hub. A reconnect with a long offline backlog is
// therefore drained at a steady pace instead of dumping every row at once.
const outboxSendWindow = 64

// flushOutbox serializes the pending sends. The row stays pending until the
// hub's EnvelopeAck arrives, but a successful send leases it until the ack
// timeout (or a fresh connection) so re-querying the queue after another ack
// does not resend the rows already in flight. Only as many rows as fit under
// outboxSendWindow are offered.
func (s *Service) flushOutbox(ctx context.Context) error {
	s.flushMu.Lock()
	defer s.flushMu.Unlock()
	s.mu.Lock()
	client := s.client
	s.mu.Unlock()
	if client == nil {
		return nil
	}
	nowMs := s.now().UnixMilli()
	if _, err := s.store.ExpireOutbox(ctx, nowMs); err != nil {
		return err
	}
	inFlight, err := s.store.CountOutboxAwaitingAckForGroup(ctx, s.hub.GroupID, nowMs)
	if err != nil {
		return err
	}
	room := outboxSendWindow - inFlight
	if room <= 0 {
		return nil
	}
	items, err := s.store.PendingOutboxForGroup(ctx, s.hub.GroupID, nowMs, room)
	if err != nil {
		return err
	}
	for _, entry := range items {
		if err := ctx.Err(); err != nil {
			return err
		}
		if rows, rowErr := s.store.DeliveriesForMessage(ctx, entry.MsgID); rowErr == nil && len(rows) > 0 {
			allTerminal := true
			for _, row := range rows {
				if !row.State.Terminal() {
					allTerminal = false
					break
				}
			}
			if allTerminal {
				// A direct LAN delivery can finish every per-recipient row
				// without ever involving the hub. Do not upload that envelope
				// afterwards just because its outbox row was held briefly.
				if ackErr := s.store.AckOutbox(ctx, entry.MsgID); ackErr != nil &&
					!errors.Is(ackErr, localstore.ErrOutboxNotFound) {
					return ackErr
				}
				continue
			}
		}
		if err := client.SendEnvelope(entry.Payload); err != nil {
			next := s.now().Add(s.retryMin).UnixMilli()
			_ = s.store.DeferOutbox(context.Background(), entry.MsgID, next, err.Error())
			return err
		}
		// Lease the row while its EnvelopeAck is in flight. The lease is a
		// fixed multiple of the retry interval: tying it to the attempt
		// counter let a few lost acks stretch it to an hour and starve the
		// send window of slots.
		next := s.now().Add(2 * s.deliveryRetry).UnixMilli()
		if err := s.store.DeferOutbox(ctx, entry.MsgID, next, ""); err != nil &&
			!errors.Is(err, localstore.ErrOutboxNotFound) {
			return err
		}
	}
	return nil
}

// Run connects, serves the hub stream and reconnects with bounded backoff
// until ctx is cancelled. It returns nil after a normal cancellation.
func (s *Service) Run(ctx context.Context) error {
	if len(s.hub.GroupID) == 0 || (s.hub.URL == "" && s.hub.QUICURL == "") {
		// Local-pair-only runtime: there is no hub session to dial. Direct LAN
		// sessions are served independently; run the local retry loop until
		// shutdown.
		ticker := time.NewTicker(s.fileRetry)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return nil
			case <-ticker.C:
				if _, err := s.store.ExpireOutbox(ctx, s.now().UnixMilli()); err != nil {
					s.logger.Debug("expire local outbox failed", "error", err)
				}
				if _, err := s.store.ExpireDeliveries(ctx, s.now().UnixMilli()); err != nil {
					s.logger.Debug("expire local deliveries failed", "error", err)
				}
				s.flushLocalOutbox(ctx)
				s.retryFileTransfers(ctx)
			}
		}
	}
	localMaintenanceCtx, stopLocalMaintenance := context.WithCancel(ctx)
	defer stopLocalMaintenance()
	go s.runLocalMaintenance(localMaintenanceCtx)
	relayCtx, cancelRelay := context.WithCancel(ctx)
	defer cancelRelay()
	if s.relayListener {
		go s.serveRelayPeers(relayCtx)
	}
	delay := s.retryMin
	for {
		if err := ctx.Err(); err != nil {
			return nil
		}
		if s.isClosed() {
			return nil
		}
		err := s.runOnce(ctx, func() { delay = s.retryMin })
		if ctx.Err() != nil || s.isClosed() {
			return nil
		}
		if err != nil && s.onConnectionChanged != nil {
			s.onConnectionChanged(ConnectionEvent{Error: err.Error()})
		}
		s.mu.Lock()
		s.lastErr = ""
		if err != nil {
			s.lastErr = err.Error()
		}
		s.mu.Unlock()
		if err == nil {
			return nil
		}
		if errors.Is(err, ErrRevoked) {
			s.mu.Lock()
			s.revoked = true
			s.mu.Unlock()
			return err
		}
		if !s.waitReconnect(ctx, delay) {
			return nil
		}
		delay *= 2
		if delay > s.retryMax {
			delay = s.retryMax
		}
	}
}

// PauseReconnectUntil suppresses automatic hub reconnect attempts until
// untilMs (Unix milliseconds). Local LAN peer sessions keep running. A zero or
// past value resumes immediately.
func (s *Service) PauseReconnectUntil(untilMs int64) {
	s.mu.Lock()
	s.reconnectPausedUntilMs = untilMs
	wake := s.reconnectWake
	s.reconnectWake = make(chan struct{})
	s.mu.Unlock()
	if wake != nil {
		close(wake)
	}
}

// ResumeReconnect clears a reconnect pause and wakes a waiting Run loop.
func (s *Service) ResumeReconnect() { s.PauseReconnectUntil(0) }

// ReconnectPausedUntilMs reports the current reconnect pause deadline.
func (s *Service) ReconnectPausedUntilMs() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.reconnectPausedUntilMs
}

func (s *Service) waitReconnect(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	for {
		if s.ReconnectPausedUntilMs() > s.now().UnixMilli() {
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			return s.waitReconnectPause(ctx)
		}
		s.mu.Lock()
		wake := s.reconnectWake
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			timer.Stop()
			return false
		case <-timer.C:
			return s.ReconnectPausedUntilMs() <= s.now().UnixMilli() || s.waitReconnectPause(ctx)
		case <-wake:
		}
	}
}

func (s *Service) waitReconnectPause(ctx context.Context) bool {
	for {
		until := s.ReconnectPausedUntilMs()
		if until <= s.now().UnixMilli() {
			return true
		}
		wait := time.Until(time.UnixMilli(until))
		if wait < 0 {
			wait = 0
		}
		timer := time.NewTimer(wait)
		s.mu.Lock()
		wake := s.reconnectWake
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			timer.Stop()
			return false
		case <-wake:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (s *Service) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

// dialHub prefers the QUIC binding when available and falls back to WSS.
// The 2 second per-transport attempt matches the endpoint ordering in
// docs/protocol.md §2.1; the outer Run loop supplies reconnect backoff.
func (s *Service) dialHub(ctx context.Context) (hubClient, string, error) {
	var lastErr error
	if s.hub.QUICURL != "" {
		attempt, cancel := context.WithTimeout(ctx, 2*time.Second)
		client, err := quictransport.Dial(attempt, s.hub.QUICURL, quictransport.ClientConfig{
			Identity: s.identity, PeerLookup: s.peerLookup(),
			ExpectedServerID: append([]byte(nil), s.hub.DeviceID...),
			AllowUnpaired:    false, Rand: s.random,
		})
		cancel()
		if err == nil {
			return client, "quic", nil
		}
		if IsRevokedError(err) {
			return nil, "", wrapRevokedError(err)
		}
		lastErr = err
		s.logger.Warn("QUIC dial failed; trying WSS fallback", "error", err)
	}
	if s.hub.URL != "" {
		client, err := wss.Dial(ctx, s.hub.URL, wss.ClientConfig{
			Identity: s.identity, PeerLookup: s.peerLookup(),
			ExpectedServerID: append([]byte(nil), s.hub.DeviceID...),
			AllowUnpaired:    false, Rand: s.random,
		})
		if err == nil {
			return client, "wss", nil
		}
		if IsRevokedError(err) {
			return nil, "", wrapRevokedError(err)
		}
		lastErr = err
		s.logger.Warn("WSS fallback failed", "error", err)
	}
	return nil, "", lastErr
}

func (s *Service) runOnce(ctx context.Context, onConnected func()) error {
	client, transport, err := s.dialHub(ctx)
	if err != nil {
		return err
	}
	res := client.Result()
	if res.NeedsPairing {
		_ = client.Close()
		return ErrNeedsPairing
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		_ = client.Close()
		return nil
	}
	s.client = client
	s.transport = transport
	s.connected = true
	s.membersSynced = false
	s.connectionStartedMs = s.now().UnixMilli()
	connectionCtx := withConnectionStart(ctx, s.connectionStartedMs)
	// A KeyGrant may already have advanced this device beyond the epoch the
	// hub still reports; never downgrade to AuthOk.KeyEpoch.
	if res.KeyEpoch > s.epoch {
		if _, keyErr := s.keys.GroupKey(s.hub.GroupID, res.KeyEpoch); keyErr == nil {
			s.epoch = res.KeyEpoch
		} else {
			// A member offline during a rotation has no key for the hub's
			// current epoch yet. The hub pushes its queued KeyGrant before
			// envelopes on this connection; keep reading so it can install
			// that key, then switch epochs in handleKeyGrant.
			s.logger.Debug("waiting for KeyGrant for hub epoch",
				"epoch", res.KeyEpoch, "local_epoch", s.epoch)
		}
	}
	s.lastErr = ""
	s.mu.Unlock()
	if s.onConnectionChanged != nil {
		s.onConnectionChanged(ConnectionEvent{Connected: true, Transport: transport})
	}
	if onConnected != nil {
		onConnected()
	}
	if pinger, ok := client.(transportPingCloser); ok {
		stopHeartbeat := startTransportHeartbeat(ctx, pinger, transportHeartbeatInterval, s.now)
		defer stopHeartbeat()
	}
	s.pruneExpiredEpochKeys(ctx)
	s.notifyPeersChanged()
	stopWatch := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = client.Close()
		case <-stopWatch:
		}
	}()
	defer close(stopWatch)
	stopAutoRotate := make(chan struct{})
	defer close(stopAutoRotate)
	if s.rotateIntervalDays > 0 {
		go func() {
			ticker := time.NewTicker(time.Hour)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-stopAutoRotate:
					return
				case <-ticker.C:
					s.tryScheduledRotation(ctx)
				}
			}
		}()
	}
	stopKeyGrantRetry := make(chan struct{})
	defer close(stopKeyGrantRetry)
	go func() {
		ticker := time.NewTicker(s.keyGrantRetry)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-stopKeyGrantRetry:
				return
			case <-ticker.C:
				s.retryPendingKeyGrants(ctx, false)
			}
		}
	}()
	stopDeliveryRetry := make(chan struct{})
	defer close(stopDeliveryRetry)
	go func() {
		ticker := time.NewTicker(s.deliveryRetry)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-stopDeliveryRetry:
				return
			case <-ticker.C:
				// Retry rows whose ack timeout expired without an EnvelopeAck.
				if err := s.flushOutbox(ctx); err != nil {
					s.logger.Debug("outbox retry sweep failed", "error", err)
				}
				s.retryPendingDeliveries(ctx, false)
				s.pruneSettledLedgers(ctx)
			}
		}
	}()
	stopFileRetry := make(chan struct{})
	defer close(stopFileRetry)
	go func() {
		ticker := time.NewTicker(s.fileRetry)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-stopFileRetry:
				return
			case <-ticker.C:
				s.retryFileTransfers(ctx)
			}
		}
	}()
	stopFolderSync := make(chan struct{})
	defer close(stopFolderSync)
	if len(s.folders) > 0 {
		go func() {
			s.tickFolders(ctx)
			ticker := time.NewTicker(s.folderInterval)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-stopFolderSync:
					return
				case <-ticker.C:
					s.tickFolders(ctx)
				}
			}
		}()
	}
	defer func() {
		s.mu.Lock()
		if s.client == client {
			s.client = nil
			s.transport = ""
			s.connected = false
			clear(s.onlinePeers)
		}
		s.mu.Unlock()
		s.notifyPeersChanged()
		_ = client.Close()
	}()
	// Start the reader before the post-connect sends. A device reconnecting
	// with a large outbox writes dozens of envelopes before it enters its read
	// loop. If this side also fills its stream flow-control window while
	// pushing the hub's queued backlog, neither side can drain the other and
	// both fail at the 10s write deadline.
	startupCtx, cancelStartup := context.WithCancel(ctx)
	defer cancelStartup()
	startupDone := make(chan error, 1)
	go func() {
		err := s.syncAfterConnect(withConnectionStart(startupCtx, s.connectionStartedMs), client)
		startupDone <- err
		if err != nil {
			_ = client.Close()
		}
	}()
	// Handling a frame can synchronously acknowledge it. If that write blocks
	// on QUIC flow control, the reader must keep draining the other direction
	// instead of stalling, otherwise both peers can block on their writes.
	inbound := newInboundQueue()
	handlerDone := make(chan error, 1)
	go func() {
		for {
			job, ok := inbound.pop()
			if !ok {
				handlerDone <- nil
				return
			}
			if err := job(); err != nil {
				handlerDone <- err
				go func() { _ = client.Close() }()
				return
			}
		}
	}()
	// Chunk frames can finish a file or blob and then synchronously send a
	// FileDone/ClipAck. Run them through the same ordered worker instead of
	// invoking the handler inside the transport reader.
	client.SetChunkHandler(func(payload []byte) error {
		inbound.push(func() error { return s.handleChunkFrame(connectionCtx, payload) })
		return nil
	})
	var readErr error
	for {
		m, err := client.ReadMessage()
		if err != nil {
			readErr = err
			break
		}
		msg := m
		inbound.push(func() error { return s.handleMessage(connectionCtx, client, msg) })
	}
	inbound.close()
	_ = client.Close()
	handlerErr := <-handlerDone
	var startupErr error
	select {
	case startupErr = <-startupDone:
	default:
		cancelStartup()
		_ = client.Close()
		startupErr = <-startupDone
	}
	if handlerErr != nil {
		return handlerErr
	}
	if startupErr != nil {
		return startupErr
	}
	return readErr
}

// announceProfile tells the hub the authenticated device's self-reported
// display metadata. Hubs that predate MemberProfile ignore the unknown control
// type, so this is safe to send on every connection.
func (s *Service) announceProfile(client hubClient) error {
	s.mu.Lock()
	name, platform, capabilities := s.deviceName, s.platform, s.capabilities
	s.mu.Unlock()
	if name == "" {
		return nil
	}
	return client.SendControl(protocol.MsgMemberProfile, map[uint8]any{
		1: name, 2: platform, 3: capabilities,
	})
}

// syncAfterConnect runs on its own goroutine so the hub connection always has
// a reader while the outbox and receipt retry sweeps write their frames.
func (s *Service) syncAfterConnect(ctx context.Context, client hubClient) error {
	if err := s.announceProfile(client); err != nil {
		return err
	}
	if err := s.announcePolicies(ctx, client); err != nil {
		s.logger.Debug("announce peer policies after connect failed", "error", err)
	}
	// On a fresh connection the hub may already have delivered a receipt
	// before this device starts reading. Force one retry sweep anyway so a
	// receipt that was lost before the reconnect is re-armed and replayed.
	s.retryPendingKeyGrants(ctx, true)
	// Retry every row the previous connection sent but never got acked; their
	// old send leases must not delay them on the new connection.
	if _, err := s.store.ResetOutboxSendLeases(ctx); err != nil {
		s.logger.Debug("reset outbox send leases after connect failed", "error", err)
	}
	if err := s.flushOutbox(ctx); err != nil {
		s.logger.Debug("flush outbox after connect failed", "error", err)
	}
	s.retryPendingDeliveries(ctx, true)
	if err := s.flushPendingAdmits(ctx, client); err != nil {
		s.logger.Debug("flush pending MemberAdmit after connect failed", "error", err)
	}
	if err := s.resumeTransfers(ctx); err != nil {
		s.logger.Debug("resume transfers after connect failed", "error", err)
	}
	return nil
}

// SetDeviceName changes the display name announced to the hub. An already
// connected hub is updated immediately; otherwise the next connection uses
// the new name.
func (s *Service) SetDeviceName(name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return fmt.Errorf("%w: device name is empty", ErrInvalidConfig)
	}
	if utf8.RuneCountInString(name) > 120 {
		return fmt.Errorf("%w: device name exceeds 120 characters", ErrInvalidConfig)
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return fmt.Errorf("%w: device name contains control characters", ErrInvalidConfig)
		}
	}
	s.mu.Lock()
	s.deviceName = name
	client := s.client
	connected := s.connected
	s.mu.Unlock()
	var announceErr error
	if client != nil && connected {
		announceErr = s.announceProfile(client)
	}
	s.announceProfileToDirectClients()
	return announceErr
}

func (s *Service) peerLookup() handshake.PeerLookup {
	return func(deviceID []byte) (ed25519.PublicKey, error) {
		if bytes.Equal(deviceID, s.hub.DeviceID) {
			return ed25519.PublicKey(append([]byte(nil), s.hub.Ed25519Public...)), nil
		}
		return nil, handshake.ErrUnknownPeer
	}
}

func (s *Service) handleMessage(ctx context.Context, client hubClient, m frame.Message) error {
	switch m.Kind {
	case frame.SealedEnvelope:
		return s.handleEnvelope(ctx, client, m.Payload)
	case frame.SealedControl:
		c, err := frame.DecodeControl(m.Payload)
		if err != nil {
			return err
		}
		return s.handleControl(ctx, client, c)
	case frame.SealedKeyGrant:
		return s.handleKeyGrant(ctx, client, m.Payload)
	default:
		// Unknown kinds are ignored for forward compatibility.
		return nil
	}
}

// handleKeyGrant opens a KeyGrant addressed to this device, persists/installs
// its epoch key(s), advances the local current epoch when newer, and sends the
// protocol KeyAck. A grant with a wrong group or recipient is ignored.
func (s *Service) handleKeyGrant(ctx context.Context, client hubClient, payload []byte) error {
	g, err := keygrant.Decode(payload)
	if err != nil {
		return nil
	}
	if !bytes.Equal(g.GroupID, s.hub.GroupID) || !bytes.Equal(g.GrantTo, s.identity.DeviceID) {
		return nil
	}
	entries, err := g.Open(s.identity.X25519Private)
	if err != nil {
		s.logger.Warn("could not open KeyGrant", "error", err)
		return nil
	}
	defer func() {
		for i := range entries {
			for j := range entries[i].Key {
				entries[i].Key[j] = 0
			}
		}
	}()
	if s.keyStore != nil {
		if err := s.keyStore.StoreGroupKeys(ctx, g.GroupID, entries); err != nil {
			return err
		}
	}
	if installer, ok := s.keys.(keyInstaller); ok {
		if err := installer.InstallGroupKeys(g.GroupID, entries); err != nil {
			return err
		}
	}
	s.mu.Lock()
	if g.Epoch > s.epoch {
		s.epoch = g.Epoch
	}
	s.mu.Unlock()
	grantID, err := g.ID()
	if err != nil {
		return nil
	}
	s.pruneExpiredEpochKeys(ctx)
	return client.SendControl(protocol.MsgKeyAck, map[uint8]any{1: g.Epoch, 2: grantID})
}

// pruneExpiredEpochKeys applies the retention policy to old epoch keys. Only
// keys both below the protocol's accepted window (current-1) and older than
// the retention period are removed, so the previous epoch can always decrypt
// still-valid late content.
func (s *Service) pruneExpiredEpochKeys(ctx context.Context) {
	if s.keyRetentionDays <= 0 {
		return
	}
	s.mu.Lock()
	current := s.epoch
	s.mu.Unlock()
	if current <= 1 {
		return
	}
	below := current - 1
	cutoffMs := s.now().Add(-time.Duration(s.keyRetentionDays) * 24 * time.Hour).UnixMilli()
	if s.keyStore != nil {
		n, err := s.keyStore.DeleteGroupKeysExpired(ctx, s.hub.GroupID, below, cutoffMs)
		if err != nil {
			s.logger.Warn("prune expired epoch keys failed", "error", err)
		} else if n > 0 {
			s.logger.Info("pruned expired epoch keys", "count", n, "below_epoch", below)
		}
		// Mirror the persisted set: the in-memory ring used to drop every key
		// below current-1 immediately, so two rotations inside the retention
		// window made still-valid old-epoch envelopes undecryptable.
		if entries, loadErr := s.keyStore.LoadGroupKeys(ctx, s.hub.GroupID); loadErr == nil {
			keep := make(map[uint32]struct{}, len(entries))
			for _, entry := range entries {
				keep[entry.Epoch] = struct{}{}
			}
			if pruner, ok := s.keys.(interface {
				PruneGroupKeysExcept([]byte, map[uint32]struct{})
			}); ok {
				pruner.PruneGroupKeysExcept(s.hub.GroupID, keep)
			}
			return
		}
	}
	if pruner, ok := s.keys.(interface{ PruneGroupKeysBelow([]byte, uint32) }); ok {
		pruner.PruneGroupKeysBelow(s.hub.GroupID, below)
	}
}

func (s *Service) handleControl(ctx context.Context, client hubClient, c frame.Control) error {
	switch c.Type {
	case protocol.MsgEnvelopeAck:
		msgID, err := codec.GetBytes(c.Msg, 1)
		if err != nil {
			return nil
		}
		if err := s.store.AckOutbox(ctx, msgID); err != nil {
			if errors.Is(err, localstore.ErrOutboxNotFound) {
				// Duplicate/unknown ack: no state changed. Flushing here would
				// make every repeated ack re-send the pending window.
				return nil
			}
			return err
		}
		if _, err := s.store.MarkDeliveriesSent(ctx, msgID, s.now().UnixMilli()); err != nil {
			return err
		}
		// The ack frees one window slot; flushOutbox offers at most that many
		// next rows that are not already leased.
		return s.flushOutbox(ctx)
	case protocol.MsgEnvelopeReject:
		msgID, err := codec.GetBytes(c.Msg, 1)
		if err != nil {
			return nil
		}
		reason, _ := codec.GetText(c.Msg, 3)
		code, _ := codec.GetUint16(c.Msg, 2)
		reason = withProtocolUpgradeHint(protocol.ErrorCode(code), reason)
		if protocol.ErrorRetryable(protocol.ErrorCode(code)) {
			// The hub could not persist the envelope right now (storage
			// busy, quota, rate limit). Keep the row pending with backoff
			// instead of failing a delivery that a later retry would deliver.
			next := s.now().Add(s.deliveryRetry).UnixMilli()
			if err := s.store.DeferOutbox(ctx, msgID, next, reason); err != nil &&
				!errors.Is(err, localstore.ErrOutboxNotFound) {
				return err
			}
			s.logger.Debug("hub deferred envelope; retrying", "code", code, "reason", reason)
			return nil
		}
		if err := s.store.FailOutbox(ctx, msgID, reason); err != nil && !errors.Is(err, localstore.ErrOutboxNotFound) {
			return err
		}
		if _, err := s.store.FailDeliveriesByMessage(ctx, msgID, reason, s.now().UnixMilli()); err != nil {
			return err
		}
		return nil
	case protocol.MsgPairHello:
		return s.handlePairHello(ctx, client, c)
	case protocol.MsgPairConfirm:
		return s.handlePairConfirm(ctx, client, c)
	case protocol.MsgPairReject:
		return s.handlePairReject(c)
	case protocol.MsgPairAccept:
		// PairAccept is only meaningful to a needs_pairing candidate; a
		// trusted Service ignores unsolicited browser-visible pairing relays.
		return nil
	case protocol.MsgDevList:
		return s.handleDevList(ctx, c)
	case protocol.MsgMemberProfile:
		return s.handleDirectMemberProfile(ctx, c)
	case protocol.MsgRevoke:
		// A local-group dissolution notice must be an authenticated,
		// encrypted envelope (handleLocalLeaveEnvelope). A bare control frame
		// cannot carry group/recipient authorization and must not delete data.
		return nil
	case protocol.MsgPing:
		nonce, err := codec.GetBytes(c.Msg, 1)
		if err != nil || len(nonce) != 8 {
			return nil
		}
		sentAt, _ := codec.GetInt(c.Msg, 2)
		return client.SendControl(protocol.MsgPong, map[uint8]any{1: nonce, 2: sentAt})
	case protocol.MsgPong:
		return nil
	case protocol.MsgError:
		code, _ := codec.GetUint16(c.Msg, 1)
		reason, _ := codec.GetText(c.Msg, 2)
		message := withProtocolUpgradeHint(protocol.ErrorCode(code), reason)
		s.mu.Lock()
		s.lastErr = message
		s.mu.Unlock()
		s.logger.Warn("hub protocol error", "code", code, "reason", message)
		return nil
	case protocol.MsgChunkFetch:
		return s.serveDirectChunkFetch(ctx, client, c)
	case protocol.MsgKeyAck:
		return s.handleKeyAck(ctx, c)
	default:
		s.logger.Debug("ignoring control message", "type", c.Type.String())
		return nil
	}
}

// withProtocolUpgradeHint turns the generic hard-cut rejection for retired
// message types or an old protocol version into an actionable message.
func withProtocolUpgradeHint(code protocol.ErrorCode, reason string) string {
	if code == protocol.ErrUnsupportedType || code == protocol.ErrBadVersion {
		if reason == "" {
			return "当前 Necto 版本与对端不兼容，请升级 Necto 后重试"
		}
		return "当前 Necto 版本与对端不兼容，请升级 Necto 后重试：" + reason
	}
	return reason
}

// handleDevList keeps the local peer table aligned with the hub's active member
// list. The hub includes optional id_pub/x_pub fields (9/10) so a device can
// add newly paired members; when include_offline is true, local peers that the
// hub no longer lists are marked revoked (e.g. the temporary bootstrap anchor).
func (s *Service) handleDevList(ctx context.Context, c frame.Control) error {
	arr, err := codec.GetArray(c.Msg, 1)
	if err != nil {
		return nil
	}
	includeOffline, _ := codec.GetBool(c.Msg, 2)
	nowMs := s.now().UnixMilli()
	listed := make(map[string]struct{}, len(arr))
	onlineValues := make(map[string]bool, len(arr))
	var listedEpoch uint32
	for _, raw := range arr {
		m, err := codec.AsMap(raw)
		if err != nil {
			continue
		}
		id, err := codec.GetBytes(m, 1)
		if err != nil || len(id) != ids.DeviceIDSize {
			continue
		}
		if epochValue, err := codec.GetUint(m, 8); err == nil && uint32(epochValue) > listedEpoch {
			listedEpoch = uint32(epochValue)
		}
		if bytes.Equal(id, s.identity.DeviceID) {
			continue
		}
		listed[string(id)] = struct{}{}
		online, _ := codec.GetBool(m, 3)
		onlineValues[string(id)] = online
		var idPub, xPub []byte
		if v, ok := m[9]; ok && v != nil {
			idPub, _ = codec.AsBytes(v)
		}
		if v, ok := m[10]; ok && v != nil {
			xPub, _ = codec.AsBytes(v)
		}
		if len(idPub) != 32 || len(xPub) != 32 {
			// Older hubs omit the optional keys; they can still prune removed
			// peers, but cannot add a brand-new peer row.
			continue
		}
		name, _ := codec.GetText(m, 2)
		capabilities, _ := codec.GetUint(m, 5)
		platform, _ := codec.GetUint8(m, 6)
		lastSeen, _ := codec.GetInt(m, 4)
		if name == "" {
			name = "Paired device"
		}
		joined := nowMs
		if existing, err := s.store.GetMember(ctx, s.hub.GroupID, id); err == nil {
			if existing.State == localstore.PeerActive {
				joined = existing.JoinedAtMs
			}
		} else if !errors.Is(err, localstore.ErrNotFound) {
			continue
		}
		peer := localstore.Peer{
			DeviceID: append([]byte(nil), id...), GroupID: append([]byte(nil), s.hub.GroupID...),
			Name: name, Platform: platform, IDPub: append([]byte(nil), idPub...),
			XPub: append([]byte(nil), xPub...), Capabilities: capabilities,
			JoinedAtMs: joined, LastSeenMs: lastSeen,
		}
		if err := s.store.UpsertPeer(ctx, peer); err != nil {
			if errors.Is(err, localstore.ErrPeerRevoked) {
				// The hub re-admitted this revoked member after a fresh pairing.
				if reactivateErr := s.store.ReactivatePeer(ctx, peer); reactivateErr != nil {
					s.logger.Debug("DevList peer reactivate failed", "error", reactivateErr)
				}
				continue
			}
			s.logger.Debug("DevList peer upsert skipped", "error", err)
		}
	}
	s.noteHubEpoch(listedEpoch)
	if includeOffline {
		peers, err := s.store.ListGroupMembers(ctx, s.hub.GroupID, false)
		if err != nil {
			return err
		}
		// A device paired over LAN whose MemberAdmit has not reached the hub
		// yet is absent from this snapshot through no fault of its own.
		pendingAdmits, admitErr := s.store.ListPendingAdmits(ctx)
		if admitErr != nil {
			s.logger.Debug("list pending admits for DevList failed", "error", admitErr)
		}
		pending := make(map[string]struct{}, len(pendingAdmits))
		for _, item := range pendingAdmits {
			pending[string(item.DeviceID)] = struct{}{}
		}
		for _, peer := range peers {
			if _, ok := listed[string(peer.DeviceID)]; ok {
				continue
			}
			if _, ok := pending[string(peer.DeviceID)]; ok {
				continue
			}
			if err := s.store.SetMemberState(ctx, s.hub.GroupID, peer.DeviceID, localstore.PeerRevoked, nowMs); err != nil && !errors.Is(err, localstore.ErrNotFound) {
				s.logger.Debug("DevList peer revoke failed", "error", err)
				continue
			}
			// Nobody will ever acknowledge the envelopes still aimed at a
			// device the hub has removed; stop retrying them.
			if n, failErr := s.store.FailDeliveriesForPeerInGroup(ctx, s.hub.GroupID, peer.DeviceID,
				"peer was removed from the shared group", nowMs); failErr != nil {
				s.logger.Debug("fail deliveries for removed peer failed", "error", failErr)
			} else if n > 0 && s.onDeliveryChanged != nil {
				s.onDeliveryChanged()
			}
		}
	}
	s.mu.Lock()
	s.membersSynced = true
	for id := range s.onlinePeers {
		if _, ok := listed[id]; !ok {
			delete(s.onlinePeers, id)
		}
	}
	for id, online := range onlineValues {
		s.onlinePeers[id] = online
	}
	s.mu.Unlock()
	if err := s.refreshGroups(ctx); err != nil {
		s.logger.Debug("refresh groups after DevList failed", "error", err)
	}
	s.notifyPeersChanged()
	s.tryScheduledRotation(ctx)
	return nil
}

func (s *Service) notifyPeersChanged() {
	if s.onPeersChanged != nil {
		s.onPeersChanged()
	}
}

// clockSkewAllowance is the receive-side margin for a sender whose clock runs
// ahead (or a receiver whose clock runs behind). The plan's chaos budget is
// ±10 minutes.
const clockSkewAllowanceMs = int64(10 * 60 * 1000)

// envelopeExpired reports whether env is past its TTL plus the clock-skew
// margin at nowMs. TTL 0 means no expiry.
func envelopeExpired(env envelope.Envelope, nowMs int64) bool {
	return env.TTLMs > 0 && nowMs > env.SentAtMs+int64(env.TTLMs)+clockSkewAllowanceMs
}

// handleEnvelope verifies and stores one remote ClipPut. It always settles the
// hub delivery row once the message is either accepted or proven unusable, so
// one poisoned message cannot block the rest of the queue forever.
func (s *Service) handleEnvelope(ctx context.Context, client hubClient, payload []byte) error {
	env, err := envelope.Decode(payload)
	if err != nil {
		return err
	}
	if envelopeExpired(env, s.now().UnixMilli()) {
		return s.settleUnusable(ctx, client, env.MsgID, "expired envelope")
	}
	groupCtx, ok := s.groupContext(env.GroupID)
	if !ok {
		_ = s.refreshGroups(ctx)
		groupCtx, ok = s.groupContext(env.GroupID)
	}
	if !ok || groupCtx.State != localstore.GroupActive {
		return s.settleUnusable(ctx, client, env.MsgID, "group does not exist or is not active")
	}
	if groupCtx.Kind == localstore.GroupLocalPair && (s.isRelayClient(client) || s.isHubClient(client)) {
		// Appendix A.11 / §6.3: a local pair is LAN-only. Its envelopes must
		// never be accepted from the server hub or a NAS relay circuit.
		return s.settleUnusable(ctx, client, env.MsgID, "local-pair envelope arrived off the LAN")
	}
	if groupCtx.Kind == localstore.GroupLocalPair && env.Epoch != 1 {
		return s.settleUnusable(ctx, client, env.MsgID, "local-pair epoch must be 1")
	}
	// Group authorization is checked before decryption: sender must be an
	// active member of the envelope's group.
	peer, err := s.store.GetMember(ctx, env.GroupID, env.Sender)
	if err != nil || peer.State != localstore.PeerActive {
		return s.settleUnusable(ctx, client, env.MsgID, "sender is not an active member of this group")
	}
	key, err := s.keys.GroupKey(env.GroupID, env.Epoch)
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "unknown epoch")
	}
	if env.Sender == nil || bytes.Equal(env.Sender, s.identity.DeviceID) {
		return s.settleUnusable(ctx, client, env.MsgID, "envelope origin is self")
	}
	if !groupEnvelopeRecipientAllowed(groupCtx, env.Recipients, s.identity.DeviceID) {
		return s.settleUnusable(ctx, client, env.MsgID, "envelope is not addressed to this device")
	}
	if env.BodyType == protocol.MsgNotifyPut || env.BodyType == protocol.MsgNotifyReply {
		opened, err := env.Open(key, ed25519.PublicKey(peer.IDPub))
		if err != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "notification envelope verification failed")
		}
		if err := s.handleNotificationEnvelope(ctx, client, &env, opened.MsgBytes); err != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "notification envelope processing failed")
		}
		return s.sendDeliveredAck(ctx, client, env.MsgID)
	}
	if env.BodyType == protocol.MsgPeerPolicy {
		return s.handlePeerPolicyEnvelope(ctx, client, env, key, peer)
	}
	if env.BodyType == protocol.MsgClipAck {
		return s.handleClipAckEnvelope(ctx, client, env, key, peer)
	}
	if env.BodyType == protocol.MsgItemState {
		return s.handleItemStateEnvelope(ctx, client, env, key, peer)
	}
	if env.BodyType == protocol.MsgRevoke {
		return s.handleLocalLeaveEnvelope(ctx, client, env, key, peer)
	}
	if env.BodyType == protocol.MsgClipPin || env.BodyType == protocol.MsgClipDelete {
		// Retired single-group controls are rejected outright (appendix A.8).
		return s.settleUnusable(ctx, client, env.MsgID, "retired ClipPin/ClipDelete message")
	}
	if env.BodyType != protocol.MsgClipPut {
		if err := s.handleFileEnvelope(ctx, env, key, ed25519.PublicKey(peer.IDPub)); err != nil {
			return s.settleUnusable(ctx, client, env.MsgID, "file envelope processing failed")
		}
		return s.sendDeliveredAck(ctx, client, env.MsgID)
	}
	clip, err := clipsync.OpenClipPut(env, key, ed25519.PublicKey(peer.IDPub))
	if err != nil {
		return s.settleUnusable(ctx, client, env.MsgID, "envelope verification failed")
	}
	if clip.Kind == protocol.KindFileList {
		if clip.Blob == nil || clip.Blob.Inline == nil {
			_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
			return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
				"file-list manifest is missing", 0)
		}
	} else if clip.Payload.Inline == nil {
		if !largeRichClipKindSupported(clip.Kind) || clip.Blob == nil || clip.Blob.Inline == nil {
			_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
			return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
				"unsupported clip kind or payload", 0)
		}
	} else if !inlineClipKindSupported(clip.Kind) {
		_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
			"unsupported clip kind or payload", 0)
	}
	// Dedupe runs before the content-policy and catch-up checks so a retry of
	// an envelope this device already handled is answered with its original
	// outcome. Checking policy first let a later policy change flip an applied
	// delivery to "rejected" on the sender's ledger.
	//
	// Serialize the item-existence check and the first-copy insert. Two groups
	// can deliver the same item concurrently; without this lock both can miss
	// the item and one can then fall into ErrDuplicateEvent without unioning
	// its group or triggering state catch-up.
	s.clipIngestMu.Lock()
	defer s.clipIngestMu.Unlock()
	decision, err := s.guard.Evaluate(ctx, env.GroupID, env.MsgID, clip.Origin, clip.ContentID, clip.Seq)
	if err != nil {
		return err
	}
	switch decision {
	case clipboard.DecisionSelfOrigin:
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
			"clip origin is self", 0)
	case clipboard.DecisionDuplicate:
		result, reason, appliedAtMs, stored, err := s.clipAckOutcomeForStoredClip(ctx, clip)
		if err != nil {
			return err
		}
		if stored {
			return s.completeClipEnvelope(ctx, client, env, clip, key, result, reason, appliedAtMs)
		}
		// (origin, seq) was seen but no event with this event_id/content
		// exists locally: the sender restarted its sequence counter, so this
		// is genuinely new content. Fall through and store it.
		s.logger.Debug("reused origin seq carries new content; storing",
			"origin", hex.EncodeToString(clip.Origin), "seq", clip.Seq)
	}
	nowItemMs := s.now().UnixMilli()
	if handled, derr := s.handleExistingItemContent(ctx, client, env, clip, key, nowItemMs); derr != nil {
		return derr
	} else if handled {
		return nil
	}
	contentType := clipContentType(clip)
	receiveAllowed, err := s.contentReceiveAllowed(ctx, env.Sender, contentType)
	if err != nil {
		return err
	}
	if !receiveAllowed {
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckRejected,
			protocol.ReceiveDisabledReason(contentType), 0)
	}
	if s.isBacklog(env.Backlog) {
		// A retry of content already handled before the reconnect must still
		// receive its original outcome. Only genuinely new backlog is refused.
		if u, parseErr := uuid.FromBytes(clip.EventID); parseErr == nil {
			if _, getErr := s.store.GetEvent(ctx, u.String()); getErr == nil {
				result, reason, appliedAtMs, _, outcomeErr := s.clipAckOutcomeForStoredClip(ctx, clip)
				if outcomeErr != nil {
					return outcomeErr
				}
				return s.completeClipEnvelope(ctx, client, env, clip, key, result, reason, appliedAtMs)
			}
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckRejected,
			protocol.RejectReasonCatchUpDisabled, 0)
	}
	// Only the sender's boolean crosses the wire (I4). Everything after this
	// branch may auto-apply the payload to the local system clipboard, which is
	// exactly why the design also requires a receiver-side re-check against the
	// local policy before auto-apply (I3, design §6.4 — not implemented yet).
	if clip.Sensitive {
		return s.handleSensitiveRemoteClip(ctx, client, env, clip, key, s.now().UnixMilli())
	}
	nowMs := s.now().UnixMilli()
	if clip.Kind == protocol.KindFileList {
		return s.handleFileListClip(ctx, client, env, clip, key, nowMs)
	}
	if clip.Payload.Inline == nil {
		return s.handleBlobRichClip(ctx, client, env, clip, key, nowMs)
	}
	if clip.Kind != protocol.KindText {
		return s.handleRichClip(ctx, client, env, clip, key, nowMs)
	}
	text := string(clip.Payload.Inline)
	ev, err := s.store.InsertRemoteText(ctx, localstore.RemoteText{
		EventID: clip.EventID, Origin: clip.Origin, OriginID: clip.OriginID, GroupID: env.GroupID,
		Seq: clip.Seq, ContentID: clip.ContentID, Text: text,
		CreatedAtMs: clip.CreatedAtMs, ReceivedAtMs: nowMs, ApplyState: 0,
		Sensitive: clip.Sensitive, DegradedFrom: degradedKind(clip.DegradedFrom),
	})
	if errors.Is(err, localstore.ErrDuplicateEvent) {
		_ = s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq)
		result, reason, appliedAtMs, _, outcomeErr := s.clipAckOutcomeForStoredClip(ctx, clip)
		if outcomeErr != nil {
			return outcomeErr
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, result, reason, appliedAtMs)
	}
	if err != nil {
		return err
	}
	if err := s.guard.MarkSeen(ctx, env.GroupID, env.MsgID, clip.Origin, clip.Seq); err != nil {
		return err
	}
	if err := s.applyPendingItemStates(ctx, clip.Origin, clip.OriginID, nowMs); err != nil {
		return err
	}
	if st, stErr := s.store.GetItemState(ctx, clip.Origin, clip.OriginID); stErr == nil && st.Deleted {
		if s.onEvent != nil {
			s.onEvent(ev)
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
			"item was deleted", 0)
	}
	if !s.clipAutoApplyAllowed(clip.CreatedAtMs) {
		// Keep the history entry but do not overwrite the current clipboard with
		// an old backlog item during reconnect catch-up.
		if s.onEvent != nil {
			s.onEvent(ev)
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckStored, staleClipReason, 0)
	}
	if s.apply == nil {
		if s.onEvent != nil {
			s.onEvent(ev)
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckSkipped,
			"no clipboard applier configured", 0)
	}
	if err := s.apply(ctx, text); err != nil {
		s.logger.Warn("apply remote text failed", "error", err)
		if s.onEvent != nil {
			s.onEvent(ev)
		}
		return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckFailed,
			"clipboard apply failed", 0)
	}
	appliedAtMs := s.now().UnixMilli()
	if err := s.store.MarkApplied(ctx, ev.ID, appliedAtMs); err != nil {
		return err
	}
	_ = s.guard.RecordApplied(ctx, env.GroupID, clip.ContentID)
	ev.ApplyState = 1
	ev.AppliedAtMs = appliedAtMs
	if s.onEvent != nil {
		s.onEvent(ev)
	}
	return s.completeClipEnvelope(ctx, client, env, clip, key, clipboard.AckApplied, "", appliedAtMs)
}

// groupEnvelopeRecipientAllowed enforces the recipient part of group
// authorization before decryption. An empty recipient list is the protocol's
// broadcast form (every active member except the sender); an explicit list
// must contain this device and may only name active members of the same group.
func groupEnvelopeRecipientAllowed(gc *GroupContext, recipients [][]byte, self []byte) bool {
	if len(recipients) == 0 {
		return true
	}
	hasSelf := false
	for _, recipient := range recipients {
		if bytes.Equal(recipient, self) {
			hasSelf = true
			continue
		}
		if _, ok := gc.member(recipient); !ok {
			return false
		}
	}
	return hasSelf
}

func (s *Service) settleUnusable(ctx context.Context, client hubClient, msgID []byte, reason string) error {
	s.logger.Warn("discarding unusable envelope", "reason", reason)
	return s.sendDeliveredAck(ctx, client, msgID)
}

func (s *Service) sendDeliveredAck(ctx context.Context, client hubClient, msgID []byte) error {
	if err := client.SendDeliveredAck([][]byte{msgID}); err != nil {
		return err
	}
	_ = ctx
	return nil
}

// Close disconnects and prevents further Run reconnects. Local data remains.
func (s *Service) Close() error {
	s.mu.Lock()
	s.closed = true
	client := s.client
	s.client = nil
	s.connected = false
	s.mu.Unlock()
	if client != nil {
		return client.Close()
	}
	return nil
}

// DeviceIDHex is a convenience for logging.
func (s *Service) DeviceIDHex() string { return hex.EncodeToString(s.identity.DeviceID) }
