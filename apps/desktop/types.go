//go:build windows || darwin

package main

// DesktopStatus is the JSON shape consumed by the Wails frontend. It contains
// only local facts: network pairing/transport are reported as unavailable
// until the sync engine exists rather than being simulated.
type DesktopStatus struct {
	Version            string `json:"version"`
	DeviceID           string `json:"device_id"`
	DeviceName         string `json:"device_name"`
	Platform           string `json:"platform"`
	Paired             bool   `json:"paired"`
	Revoked            bool   `json:"revoked"`
	Online             bool   `json:"online"`
	Transport          string `json:"transport"`
	Epoch              uint32 `json:"epoch"`
	SyncAvailable      bool   `json:"sync_available"`
	Paused             bool   `json:"paused"`
	PausedUntilMs      int64  `json:"paused_until_ms"`
	ClipboardEnabled   bool   `json:"clipboard_enabled"`
	ClipboardWatching  bool   `json:"clipboard_watching"`
	ClipboardPollMs    int    `json:"clipboard_poll_ms"`
	HistoryCount       int64  `json:"history_count"`
	PinnedCount        int64  `json:"pinned_count"`
	TodayCount         int64  `json:"today_count"`
	LastCaptureMs      int64  `json:"last_capture_ms"`
	CapturesThisRun    int64  `json:"captures_this_run"`
	SensitiveSkipped   int64  `json:"sensitive_skipped"`
	AutostartEnabled   bool   `json:"autostart_enabled"`
	AutostartSupported bool   `json:"autostart_supported"`
	TrayAvailable      bool   `json:"tray_available"`
	ConfigPath         string `json:"config_path"`
	DataDir            string `json:"data_dir"`
	HubURL             string `json:"hub_url"`
	HubEnabled         bool   `json:"hub_enabled"`
	LastError          string `json:"last_error"`
	SyncNote           string `json:"sync_note"`
	// ReconnectPausedUntilMs is non-zero while automatic server reconnects are
	// suspended; LAN direct sync is unaffected.
	ReconnectPausedUntilMs int64 `json:"reconnect_paused_until_ms"`
	// LanCandidates are Necto device ids currently seen by mDNS before pairing.
	// They are address hints only; the pairing handshake still pins the
	// invited inviter identity from the one-time code.
	LanCandidates []string `json:"lan_candidates"`
	// LocalOnly means this device belongs to a group created without a server;
	// it is waiting for an administrator bind token to attach to a hub.
	LocalOnly bool `json:"local_only"`
	// LocalReady means the local core opened successfully. It is independent
	// of any access group or server connection and is the only shell gate.
	LocalReady bool `json:"local_ready"`
	// ServerAccessState is scoped to server access, not to the application:
	// none|disabled|connecting|online|offline|revoked.
	ServerAccessState string `json:"server_access_state"`
	// LanDevices is the richer devices-page form of LanCandidates. Addresses
	// are likewise untrusted mDNS hints, shown only to make LAN visibility
	// explicit (in particular for devices that are not paired yet).
	LanDevices []LanCandidate `json:"lan_devices"`

	// TodayTextCount is the text-only share of TodayCount.
	TodayTextCount int64 `json:"today_text_count"`
	// DailyCounts covers the last seven local calendar days, oldest first.
	DailyCounts []DayCount `json:"daily_counts"`
	// SyncPermissions are the device-wide category defaults, matching the
	// Android app's global content permission masks.
	SyncPermissions DesktopSyncPermissions `json:"sync_permissions"`
}

// DesktopSyncPermissions carries the device-wide seven-bit content masks.
type DesktopSyncPermissions struct {
	SendMask    int `json:"send_mask"`
	ReceiveMask int `json:"receive_mask"`
}

// DayCount is one local calendar day of clipboard history for the overview.
type DayCount struct {
	DayStartMs int64 `json:"day_start_ms"`
	Count      int64 `json:"count"`
}

// LanCandidate pairs one mDNS device id with its current address hint.
type LanCandidate struct {
	DeviceID string `json:"device_id"`
	Address  string `json:"address"`
	// Name is the peer's mDNS display-name hint. It is only used for nearby
	// devices that are not paired yet; paired rows show the trusted peer name.
	Name string `json:"name,omitempty"`
}

// HistoryEvent is the list-view form of a local clipboard capture.
type HistoryEvent struct {
	ID            string `json:"id"`
	Kind          int    `json:"kind"`
	Preview       string `json:"preview"`
	SizeBytes     int64  `json:"size_bytes"`
	CreatedAtMs   int64  `json:"created_at_ms"`
	ReceivedAtMs  int64  `json:"received_at_ms"`
	Pinned        bool   `json:"pinned"`
	ApplyState    int    `json:"apply_state"`
	AppliedAtMs   int64  `json:"applied_at_ms"`
	Origin        string `json:"origin"`
	Seq           uint64 `json:"seq"`
	Local         bool   `json:"local"`
	Sensitive     bool   `json:"sensitive"`
	SensitiveRule string `json:"sensitive_rule,omitempty"`
	DegradedFrom  int    `json:"degraded_from,omitempty"`
	// SentByUser distinguishes an explicit send from an automatic local
	// clipboard capture; both have Origin pointing at this device.
	SentByUser bool `json:"sent_by_user,omitempty"`
	// SentToDevice is true when this event has a device delivery row, whether
	// it was sent explicitly or by automatic clipboard sync.
	SentToDevice bool `json:"sent_to_device,omitempty"`
	// DeliveryState is the outgoing clipboard item summary. Counts are over
	// logical recipients, never per group copy.
	DeliveryState     string `json:"delivery_state,omitempty"`
	DeliveryReason    string `json:"delivery_reason,omitempty"`
	DeliveryTotal     int    `json:"delivery_total,omitempty"`
	DeliveryDelivered int    `json:"delivery_delivered,omitempty"`
}

// HistoryDetail is returned on demand so list queries never ship full text for
// every clipboard capture to the WebView.
type HistoryDetail struct {
	HistoryEvent
	Text          string        `json:"text"`
	ContentBase64 string        `json:"content_base64,omitempty"`
	Files         []HistoryFile `json:"files,omitempty"`
	// DeliveryPeers mirrors the Android app's per-peer/per-group delivery
	// view. State strings use the app's DeliveryOutcome vocabulary.
	DeliveryPeers map[string]DesktopDeliveryPeer `json:"delivery_peers,omitempty"`
}

// DesktopDeliveryCopy is one group copy's delivery state.
type DesktopDeliveryCopy struct {
	State       string `json:"state"`
	Reason      string `json:"reason,omitempty"`
	UpdatedAtMs int64  `json:"updated_at_ms"`
	RetryCount  int    `json:"retry_count,omitempty"`
}

// DesktopDeliveryPeer matches the shape of the Android app's
// HistoryEntry.deliveryPeers entry: an aggregate for the device plus one
// state per group copy.
type DesktopDeliveryPeer struct {
	State       string                         `json:"state"`
	Reason      string                         `json:"reason,omitempty"`
	UpdatedAtMs int64                          `json:"updated_at_ms"`
	RetryCount  int                            `json:"retry_count,omitempty"`
	Copies      map[string]DesktopDeliveryCopy `json:"copies,omitempty"`
}

// HistoryFile is one entry of a kind=4 file-list clipboard preview.
type HistoryFile struct {
	Name      string `json:"name"`
	Size      uint64 `json:"size"`
	Available bool   `json:"available"`
}

// HistoryQuery mirrors localstore.HistoryQuery without exposing storage types
// to the generated Wails bindings.
type HistoryQuery struct {
	Query            string `json:"query"`
	Limit            int    `json:"limit"`
	BeforeMs         int64  `json:"before_ms"`
	PinnedOnly       bool   `json:"pinned_only"`
	Kind             *int   `json:"kind,omitempty"`
	Origin           string `json:"origin,omitempty"`
	SinceMs          int64  `json:"since_ms,omitempty"`
	UntilMs          int64  `json:"until_ms,omitempty"`
	ExcludeSensitive bool   `json:"exclude_sensitive,omitempty"`
}

// FileHistoryQuery is the filter set for the local file-transfer history.
// Direction is all|in|out; Status is all|active|done|failed|cancelled; and
// TimeRange is all|today|7d|30d.
type FileHistoryQuery struct {
	Query     string `json:"query"`
	Direction string `json:"direction"`
	Status    string `json:"status"`
	TimeRange string `json:"time_range"`
	Limit     int    `json:"limit"`
	Offset    int    `json:"offset"`
}

// FileHistoryItem intentionally contains local metadata only: no encrypted
// manifests, chunk ids or file bytes cross into the WebView.
type FileHistoryItem struct {
	TransferID string `json:"transfer_id"`
	// TransferIDs lists every group copy when the item is aggregated by origin.
	TransferIDs []string `json:"transfer_ids,omitempty"`
	Direction   string   `json:"direction"`
	// ReceiveState uses the App's receiveState vocabulary for incoming items:
	// received|declined|cancelled|failed. Empty while still in progress.
	ReceiveState string `json:"receive_state,omitempty"`
	OriginID     string `json:"origin_id,omitempty"`
	OriginDevice string `json:"origin_device,omitempty"`
	GroupID      string `json:"group_id,omitempty"`
	Name         string `json:"name"`
	SizeBytes    int64  `json:"size_bytes"`
	Mime         string `json:"mime"`
	BytesDone    int64  `json:"bytes_done"`
	LocalPath    string `json:"local_path"`
	Sender       string `json:"sender"`
	SenderName   string `json:"sender_name"`
	Error        string `json:"error"`
	Pinned       bool   `json:"pinned"`
	CreatedAtMs  int64  `json:"created_at_ms"`
	UpdatedAtMs  int64  `json:"updated_at_ms"`
	// Targets is one per-recipient state row for an outgoing transfer copy.
	Targets []DesktopFileTarget `json:"targets,omitempty"`
	// DeliveryPeers is the item-level aggregate across every group copy,
	// matching the Android app's HistoryEntry shape/vocabulary.
	DeliveryState  string                         `json:"delivery_state,omitempty"`
	DeliveryReason string                         `json:"delivery_reason,omitempty"`
	DeliveryPeers  map[string]DesktopDeliveryPeer `json:"delivery_peers,omitempty"`
}

// DesktopFileTarget is one recipient of an outgoing file copy.
type DesktopFileTarget struct {
	PeerID      string `json:"peer_id"`
	PeerName    string `json:"peer_name"`
	State       string `json:"state"`
	Reason      string `json:"reason,omitempty"`
	RetryCount  int    `json:"retry_count,omitempty"`
	UpdatedAtMs int64  `json:"updated_at_ms"`
	BytesDone   int64  `json:"bytes_done"`
	// TransferIDs are the transfer copies (one per group) to which this
	// recipient belongs, so the UI can cancel all of that device's copies.
	TransferIDs []string `json:"transfer_ids,omitempty"`
}

type FileHistorySummary struct {
	Sent     int64 `json:"sent"`
	Received int64 `json:"received"`
	Active   int64 `json:"active"`
	Failed   int64 `json:"failed"`
}

type FileHistoryResult struct {
	Items   []FileHistoryItem  `json:"items"`
	Total   int                `json:"total"`
	HasMore bool               `json:"has_more"`
	Summary FileHistorySummary `json:"summary"`
}

type ClearResult struct {
	Removed int64 `json:"removed"`
}

// CaptureResult describes an explicit "read the clipboard now" action.
type CaptureResult struct {
	Captured bool          `json:"captured"`
	Reason   string        `json:"reason"`
	Event    *HistoryEvent `json:"event"`
}

// DesktopSettings is the editable subset of necto.toml plus OS autostart.
type DesktopSettings struct {
	DeviceName         string `json:"device_name"`
	ClipboardEnabled   bool   `json:"clipboard_enabled"`
	PollIntervalMs     int    `json:"poll_interval_ms"`
	AutostartEnabled   bool   `json:"autostart_enabled"`
	AutostartSupported bool   `json:"autostart_supported"`
	DownloadDir        string `json:"download_dir"`
	DefaultDownloadDir string `json:"default_download_dir"`
	ConfigPath         string `json:"config_path"`
	DataDir            string `json:"data_dir"`
	HubURL             string `json:"hub_url"`
	HubEnabled         bool   `json:"hub_enabled"`
	RetainDays         int    `json:"retain_days"`
	RetainItems        int    `json:"retain_items"`
	// AutoApplyMaxAgeMinutes limits automatic remote-clipboard write-back.
	AutoApplyMaxAgeMinutes int `json:"auto_apply_max_age_minutes"`
	// MaxConcurrentIncoming bounds simultaneous incoming file downloads.
	MaxConcurrentIncoming int `json:"max_concurrent_incoming"`
	// MaxConcurrentOutgoing bounds simultaneous outgoing file group copies.
	MaxConcurrentOutgoing int `json:"max_concurrent_outgoing"`
	// MaxFileBytes bounds one accepted incoming file; zero means unlimited.
	MaxFileBytes int64 `json:"max_file_bytes"`
	// UploadPolicy is the default hub strategy after a target chooses hub.
	UploadPolicy string `json:"upload_policy"`
	// AutoAccept accepts incoming drop-mode file offers automatically.
	AutoAccept bool `json:"auto_accept"`
	// CatchUpEnabled accepts content queued while this device had no path on
	// reconnect. When false the backlog is rejected without a body download.
	CatchUpEnabled bool `json:"catch_up_enabled"`
	// FileRetryCount bounds automatic re-offers for a failed file recipient.
	FileRetryCount int `json:"file_retry_count"`
	// Local transfer-owned ciphertext spool (not the hub CAS).
	SpoolMaxBytes         int64 `json:"spool_max_bytes"`
	SpoolTTLHours         int   `json:"spool_ttl_hours"`
	SpoolUsedBytes        int64 `json:"spool_used_bytes"`
	SpoolReclaimableBytes int64 `json:"spool_reclaimable_bytes"`
	SpoolLastCleanupMs    int64 `json:"spool_last_cleanup_ms"`
	SpoolOverLimit        bool  `json:"spool_over_limit"`
}

type SettingsUpdate struct {
	DeviceName       string `json:"device_name"`
	ClipboardEnabled bool   `json:"clipboard_enabled"`
	PollIntervalMs   int    `json:"poll_interval_ms"`
	AutostartEnabled bool   `json:"autostart_enabled"`
	DownloadDir      string `json:"download_dir"`
	// nil keeps the existing retention policy for older clients/tests.
	RetainDays  *int `json:"retain_days,omitempty"`
	RetainItems *int `json:"retain_items,omitempty"`
	// Zero disables the limit (always apply / unlimited concurrent files).
	AutoApplyMaxAgeMinutes int `json:"auto_apply_max_age_minutes"`
	MaxConcurrentIncoming  int `json:"max_concurrent_incoming"`
	// nil keeps the existing preference for older clients/tests.
	MaxConcurrentOutgoing *int    `json:"max_concurrent_outgoing,omitempty"`
	MaxFileBytes          *int64  `json:"max_file_bytes,omitempty"`
	UploadPolicy          *string `json:"upload_policy,omitempty"`
	AutoAccept            *bool   `json:"auto_accept,omitempty"`
	// nil keeps the existing preference for older clients/tests.
	CatchUpEnabled *bool `json:"catch_up_enabled,omitempty"`
	// nil keeps the existing preference for older clients/tests.
	FileRetryCount *int `json:"file_retry_count,omitempty"`
	// nil keeps the existing spool policy for older clients/tests.
	SpoolMaxBytes *int64 `json:"spool_max_bytes,omitempty"`
	SpoolTTLHours *int   `json:"spool_ttl_hours,omitempty"`
}

// DesktopPeerPermissions is the editable content-consent matrix for one peer.
type DesktopPeerPermissions struct {
	DeviceID       string `json:"device_id"`
	SendMask       int    `json:"send_mask"`
	ReceiveMask    int    `json:"receive_mask"`
	SendEnabled    bool   `json:"send_enabled"`
	ReceiveEnabled bool   `json:"receive_enabled"`
	RemoteSendMask int    `json:"remote_send_mask"`
	RemoteRecvMask int    `json:"remote_recv_mask"`
}
