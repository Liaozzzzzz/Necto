// Package config loads the nectod runtime configuration.
package config

import (
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/BurntSushi/toml"
	"github.com/liaozzzzzz/necto/core/install"
)

// Config is the complete necto.toml key table. Defaults come from Default, not
// from a separate example file, so code and tests always agree on them.
type Config struct {
	Device    DeviceConfig    `toml:"device"`
	Hub       HubConfig       `toml:"hub"`
	Network   NetworkConfig   `toml:"network"`
	Clipboard ClipboardConfig `toml:"clipboard"`
	Retention RetentionConfig `toml:"retention"`
	File      FileConfig      `toml:"file"`
	Security  SecurityConfig  `toml:"security"`
	Queue     QueueConfig     `toml:"queue"`
	Storage   StorageConfig   `toml:"storage"`
	Web       WebConfig       `toml:"web"`
	Log       LogConfig       `toml:"log"`
	Folders   []FolderConfig  `toml:"folders"`
}

// FolderConfig is one [[folders]] entry for P2 folder sync. Mode is "sync"
// (bidirectional) or "backup" (one-way). Backup entries must choose Role
// "source" or "target". Peers is an optional list of device id hex strings;
// empty means all active members advertising folder-sync capability.
type FolderConfig struct {
	Name  string   `toml:"name"`
	Path  string   `toml:"path"`
	Mode  string   `toml:"mode"`
	Role  string   `toml:"role"`
	Peers []string `toml:"peers"`
}

type DeviceConfig struct {
	Name string `toml:"name"`
}

type HubConfig struct {
	URL             string `toml:"url"`
	CertFingerprint string `toml:"cert_fingerprint"`
	Enabled         bool   `toml:"enabled"`
}

type NetworkConfig struct {
	MDNS bool `toml:"mdns"`
	// MDNSName optionally overrides the DNS-SD service type advertised by the
	// server. Empty keeps _necto._udp. A dev deployment can set
	// _necto-dev._udp so dev clients discover it.
	MDNSName         string `toml:"mdns_service"`
	ListenPort       int    `toml:"listen_port"`
	MaxBlockStreams  int    `toml:"max_block_streams"`
	ConnectTimeoutMs int    `toml:"connect_timeout_ms"`
	IdleTimeoutS     int    `toml:"idle_timeout_s"`
	HeartbeatS       int    `toml:"heartbeat_s"`
}

type ClipboardConfig struct {
	Enabled         bool     `toml:"enabled"`
	PollIntervalMs  int      `toml:"poll_interval_ms"`
	MaxCaptureBytes int64    `toml:"max_capture_bytes"`
	InlineThreshold int64    `toml:"inline_threshold"`
	NotifyOnApply   bool     `toml:"notify_on_apply"`
	BlockedApps     []string `toml:"blocked_apps"`
	// AutoApplyMaxAgeMinutes bounds automatic clipboard write-back for remote
	// clips. Older backlog items are still stored in history (and acknowledged
	// as stored) but are not written to the system clipboard. Zero disables the
	// limit and keeps the previous always-apply behaviour.
	AutoApplyMaxAgeMinutes int `toml:"auto_apply_max_age_minutes"`
}

type RetentionConfig struct {
	ClipMaxAgeDays        int `toml:"clip_max_age_days"`
	ClipMaxItems          int `toml:"clip_max_items"`
	TrashDays             int `toml:"trash_days"`
	FileTTLHours          int `toml:"file_ttl_hours"`
	KeyEpochRetentionDays int `toml:"key_epoch_retention_days"`
	VersionDays           int `toml:"version_days"`
}

type FileConfig struct {
	UploadPolicy    string `toml:"upload_policy"`
	AutoAccept      bool   `toml:"auto_accept"`
	DownloadDir     string `toml:"download_dir"`
	ChunkCacheBytes int64  `toml:"chunk_cache_bytes"`
	// SpoolMaxBytes bounds the transfer-owned local ciphertext spool by unique
	// chunk bytes. SpoolTTLHours is the sliding no-progress retention window.
	SpoolMaxBytes int64 `toml:"spool_max_bytes"`
	SpoolTTLHours int   `toml:"spool_ttl_hours"`
	MaxFileBytes  int64 `toml:"max_file_bytes"`
	// MaxConcurrentIncoming is the number of incoming files that may download
	// at the same time. Further offers are accepted but wait in a queue. Zero
	// means unlimited.
	MaxConcurrentIncoming int `toml:"max_concurrent_incoming"`
	// MaxConcurrentOutgoing bounds simultaneous outgoing file group copies.
	// Zero means unlimited.
	MaxConcurrentOutgoing int `toml:"max_concurrent_outgoing"`
}

type SecurityConfig struct {
	RequirePairing     bool `toml:"require_pairing"`
	RotateIntervalDays int  `toml:"rotate_interval_days"`
}

type QueueConfig struct {
	DevicesOnlineTTLS int   `toml:"devices_online_ttl_s"`
	EnvelopeBatch     int   `toml:"envelope_batch"`
	RetryBackoff      []int `toml:"retry_backoff"`
	// EnvelopeTTLHours is the default hub-side retention for envelopes whose
	// header carries ttl_ms=0. It bounds how old an offline device's backlog
	// can be when it comes back online. 0 is rejected to avoid infinite queues.
	EnvelopeTTLHours int `toml:"envelope_ttl_hours"`
	// MaxEnvelopesPerDevice caps queued (not yet delivered) envelopes per
	// recipient device. When exceeded, the oldest queued envelopes are marked
	// expired. Zero means unlimited.
	MaxEnvelopesPerDevice int `toml:"max_envelopes_per_device"`
}

type StorageConfig struct {
	Root         string `toml:"root"`
	QuotaBytes   int64  `toml:"quota_bytes"`
	GCGraceHours int    `toml:"gc_grace_hours"`
}

type WebConfig struct {
	Bind           string   `toml:"bind"`
	Enabled        bool     `toml:"enabled"`
	Admin          string   `toml:"admin"`
	AllowedOrigins []string `toml:"allowed_origins"`
}

type LogConfig struct {
	Level string `toml:"level"`
	Dir   string `toml:"dir"`
}

// DefaultConfigPath returns the platform default used by the NAS daemon.
func DefaultConfigPath() string {
	switch runtime.GOOS {
	case "windows":
		if p := os.Getenv("ProgramData"); p != "" {
			return filepath.Join(p, "necto", "necto.toml")
		}
		return filepath.Join(`C:\ProgramData`, "necto", "necto.toml")
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "Library", "Application Support", "necto", "necto.toml")
		}
	}
	return "/etc/necto/necto.toml"
}

// DesktopRoot returns the per-user data directory for the Wails desktop app.
// The desktop is a per-user process, unlike the NAS daemon, so Linux uses the
// XDG user data directory rather than /var/lib/necto.
func DesktopRoot() string {
	dataName := install.DataName()
	switch runtime.GOOS {
	case "windows":
		if p := os.Getenv("LOCALAPPDATA"); p != "" {
			return filepath.Join(p, dataName)
		}
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "AppData", "Local", dataName)
		}
		return filepath.Join(`C:\ProgramData`, dataName)
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "Library", "Application Support", dataName)
		}
	default:
		if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" {
			return filepath.Join(xdg, dataName)
		}
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, ".local", "share", dataName)
		}
	}
	return filepath.Join(os.TempDir(), dataName)
}

// DesktopConfigPath returns the desktop config location. NECTO_CONFIG overrides
// the location; otherwise it lives in the desktop data root (NECTO_ROOT-aware).
func DesktopConfigPath() string {
	if p := os.Getenv("NECTO_CONFIG"); p != "" {
		return p
	}
	root := DesktopRoot()
	if p := os.Getenv("NECTO_ROOT"); p != "" {
		root = p
	}
	return filepath.Join(root, "necto.toml")
}

// DefaultRoot returns the documented data directory for this platform.
func DefaultRoot() string {
	switch runtime.GOOS {
	case "windows":
		if p := os.Getenv("LOCALAPPDATA"); p != "" {
			return filepath.Join(p, "necto")
		}
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "AppData", "Local", "necto")
		}
		return `C:\ProgramData\necto`
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "Library", "Application Support", "necto")
		}
	}
	return "/var/lib/necto"
}

// Default returns the documented defaults from docs/runtime.md §2.1.
func Default() Config {
	host, _ := os.Hostname()
	return Config{
		Device: DeviceConfig{Name: host},
		Hub:    HubConfig{Enabled: true},
		Network: NetworkConfig{
			MDNS: true, ListenPort: 4433, MaxBlockStreams: 16,
			ConnectTimeoutMs: 2000, IdleTimeoutS: 15, HeartbeatS: 5,
		},
		Clipboard: ClipboardConfig{
			Enabled: true, PollIntervalMs: 750, MaxCaptureBytes: 64 << 20,
			InlineThreshold: 256 << 10, NotifyOnApply: true,
			BlockedApps:            []string{"keepass.exe", "1Password.exe", "KeePassXC.exe"},
			AutoApplyMaxAgeMinutes: 10,
		},
		Retention: RetentionConfig{
			ClipMaxAgeDays: 30, ClipMaxItems: 5000, TrashDays: 7,
			FileTTLHours: 24, KeyEpochRetentionDays: 30, VersionDays: 30,
		},
		File: FileConfig{
			UploadPolicy: "eager", AutoAccept: true,
			ChunkCacheBytes: 5 << 30, SpoolMaxBytes: 1024 << 20, SpoolTTLHours: 24,
			MaxFileBytes: 128 << 20, MaxConcurrentIncoming: 3, MaxConcurrentOutgoing: 3,
		},
		Security: SecurityConfig{RequirePairing: true, RotateIntervalDays: 90},
		Queue: QueueConfig{
			DevicesOnlineTTLS: 30, EnvelopeBatch: 64,
			RetryBackoff:     []int{1, 2, 4, 8, 16, 30, 60},
			EnvelopeTTLHours: 168, MaxEnvelopesPerDevice: 2000,
		},
		Storage: StorageConfig{
			Root: DefaultRoot(), QuotaBytes: 20 << 30, GCGraceHours: 24,
		},
		Web: WebConfig{
			Bind: "127.0.0.1:8080", Enabled: false,
			Admin: "embed", AllowedOrigins: []string{},
		},
		Log: LogConfig{Level: "info"},
	}
}

// Load reads a TOML file, applies NECTO_* overrides, then validates. Unknown
// keys are returned as warnings for the caller to log; decode errors fail.
func Load(path string, mustExist bool) (Config, []string, error) {
	return load(path, mustExist, Default())
}

// LoadDesktop is Load with desktop defaults: the data root is the per-user
// desktop directory, not the NAS daemon's system data directory.
func LoadDesktop(path string, mustExist bool) (Config, []string, error) {
	cfg := Default()
	cfg.Storage.Root = DesktopRoot()
	loaded, warnings, err := load(path, mustExist, cfg)
	if err != nil {
		return Config{}, warnings, err
	}
	if strings.TrimSpace(loaded.File.DownloadDir) == "" {
		loaded.File.DownloadDir = DefaultDownloadDir()
	}
	return loaded, warnings, nil
}

func load(path string, mustExist bool, cfg Config) (Config, []string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) && !mustExist {
			raw = nil
		} else {
			return Config{}, nil, fmt.Errorf("read config %q: %w", path, err)
		}
	}
	warnings := make([]string, 0)
	if len(raw) > 0 {
		md, err := toml.Decode(string(raw), &cfg)
		if err != nil {
			return Config{}, nil, fmt.Errorf("parse config %q: %w", path, err)
		}
		for _, key := range md.Undecoded() {
			warnings = append(warnings, fmt.Sprintf("unknown config key %q (ignored)", key.String()))
		}
	}

	cfg.applyEnvironment()

	root, err := expandPath(cfg.Storage.Root)
	if err != nil {
		return Config{}, warnings, err
	}
	cfg.Storage.Root = root
	if cfg.Log.Dir != "" {
		dir, err := expandPath(cfg.Log.Dir)
		if err != nil {
			return Config{}, warnings, err
		}
		cfg.Log.Dir = dir
	}
	if cfg.File.DownloadDir != "" {
		dir, err := expandPath(cfg.File.DownloadDir)
		if err != nil {
			return Config{}, warnings, err
		}
		cfg.File.DownloadDir = dir
	}
	for i := range cfg.Folders {
		dir, err := expandPath(cfg.Folders[i].Path)
		if err != nil {
			return Config{}, warnings, err
		}
		cfg.Folders[i].Path = dir
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, warnings, err
	}
	return cfg, warnings, nil
}

func (c *Config) applyEnvironment() {
	if v, ok := os.LookupEnv("NECTO_ROOT"); ok && v != "" {
		c.Storage.Root = v
	}
	if v, ok := os.LookupEnv("NECTO_LOG"); ok && v != "" {
		c.Log.Level = v
	}
	if v, ok := os.LookupEnv("NECTO_HUB"); ok {
		c.Hub.URL = v
	}
	if v, ok := os.LookupEnv("NECTO_NO_MDNS"); ok && v == "1" {
		c.Network.MDNS = false
	}
}

// Validate checks values that would otherwise fail obscurely at runtime.
func (c *Config) Validate() error {
	if c.Storage.Root == "" {
		return errors.New("storage.root must not be empty")
	}
	if c.Storage.QuotaBytes < 0 {
		return errors.New("storage.quota_bytes must not be negative")
	}
	if c.Network.ListenPort < 0 || c.Network.ListenPort > 65535 {
		return fmt.Errorf("network.listen_port must be 0..65535 (got %d)", c.Network.ListenPort)
	}
	if c.Network.MDNSName != "" &&
		(!strings.HasPrefix(c.Network.MDNSName, "_") || !strings.HasSuffix(c.Network.MDNSName, "._udp") ||
			len(c.Network.MDNSName) > 63 || strings.ContainsAny(c.Network.MDNSName, " \t\r\n/")) {
		return fmt.Errorf("network.mdns_service must look like _necto._udp or _necto-dev._udp (got %q)", c.Network.MDNSName)
	}
	if c.Clipboard.PollIntervalMs < 300 || c.Clipboard.PollIntervalMs > 2000 {
		return fmt.Errorf("clipboard.poll_interval_ms must be between 300 and 2000 (got %d)", c.Clipboard.PollIntervalMs)
	}
	if c.Clipboard.InlineThreshold <= 0 {
		return errors.New("clipboard.inline_threshold must be greater than zero")
	}
	if c.Retention.VersionDays < 0 || c.Retention.TrashDays < 0 {
		return errors.New("retention.version_days and retention.trash_days must not be negative")
	}
	if c.Queue.DevicesOnlineTTLS <= 0 {
		return errors.New("queue.devices_online_ttl_s must be greater than zero")
	}
	if c.Queue.EnvelopeTTLHours <= 0 || c.Queue.EnvelopeTTLHours > 24*365 {
		return fmt.Errorf("queue.envelope_ttl_hours must be between 1 and %d (got %d)", 24*365, c.Queue.EnvelopeTTLHours)
	}
	if c.Queue.MaxEnvelopesPerDevice < 0 {
		return errors.New("queue.max_envelopes_per_device must not be negative")
	}
	if c.Clipboard.AutoApplyMaxAgeMinutes < 0 || c.Clipboard.AutoApplyMaxAgeMinutes > 7*24*60 {
		return errors.New("clipboard.auto_apply_max_age_minutes must be between 0 and 10080")
	}
	if c.File.MaxConcurrentIncoming < 0 || c.File.MaxConcurrentIncoming > 32 {
		return errors.New("file.max_concurrent_incoming must be between 0 and 32")
	}
	if c.File.MaxConcurrentOutgoing < 0 || c.File.MaxConcurrentOutgoing > 32 {
		return errors.New("file.max_concurrent_outgoing must be between 0 and 32")
	}
	if c.File.MaxFileBytes < 0 {
		return errors.New("file.max_file_bytes must not be negative")
	}
	if c.File.SpoolMaxBytes < 64<<20 || c.File.SpoolMaxBytes > 8<<30 || c.File.SpoolMaxBytes%(64<<20) != 0 {
		return errors.New("file.spool_max_bytes must be 64 MiB..8 GiB in 64 MiB steps")
	}
	if c.File.SpoolTTLHours < 1 || c.File.SpoolTTLHours > 720 {
		return errors.New("file.spool_ttl_hours must be between 1 and 720")
	}
	if c.Web.Admin == "" {
		return errors.New("web.admin must be \"embed\", \"off\", or a directory")
	}
	if _, _, err := net.SplitHostPort(c.Web.Bind); err != nil {
		return fmt.Errorf("web.bind must be host:port: %w", err)
	}
	_, portText, _ := net.SplitHostPort(c.Web.Bind)
	port, err := strconv.Atoi(portText)
	if err != nil || port < 0 || port > 65535 {
		return fmt.Errorf("web.bind has invalid port %q", portText)
	}
	seen := make(map[string]bool, len(c.Web.AllowedOrigins))
	norm := make([]string, 0, len(c.Web.AllowedOrigins))
	for _, raw := range c.Web.AllowedOrigins {
		origin, err := normalizeOrigin(raw)
		if err != nil {
			return fmt.Errorf("web.allowed_origins: %w", err)
		}
		if !seen[origin] {
			seen[origin] = true
			norm = append(norm, origin)
		}
	}
	c.Web.AllowedOrigins = norm
	switch c.Log.Level {
	case "error", "warn", "info", "debug", "trace":
	default:
		return fmt.Errorf("log.level must be error, warn, info, debug, or trace (got %q)", c.Log.Level)
	}
	if c.File.UploadPolicy != "eager" && c.File.UploadPolicy != "lazy" {
		return fmt.Errorf("file.upload_policy must be eager or lazy (got %q)", c.File.UploadPolicy)
	}
	seenFolders := make(map[string]bool, len(c.Folders))
	for i, f := range c.Folders {
		name := strings.TrimSpace(f.Name)
		if name == "" {
			return fmt.Errorf("folders[%d].name must not be empty", i)
		}
		if seenFolders[name] {
			return fmt.Errorf("folders[%d].name %q is duplicated", i, name)
		}
		seenFolders[name] = true
		if strings.TrimSpace(f.Path) == "" {
			return fmt.Errorf("folders[%d].path must not be empty", i)
		}
		switch f.Mode {
		case "sync":
			if f.Role != "" && f.Role != "sync" {
				return fmt.Errorf("folders[%d].role must be empty or sync for sync mode", i)
			}
		case "backup":
			if f.Role != "source" && f.Role != "target" {
				return fmt.Errorf("folders[%d].role must be source or target for backup mode", i)
			}
		default:
			return fmt.Errorf("folders[%d].mode must be sync or backup (got %q)", i, f.Mode)
		}
		for _, peer := range f.Peers {
			raw, err := hex.DecodeString(strings.TrimSpace(peer))
			if err != nil || len(raw) != 16 {
				return fmt.Errorf("folders[%d].peers contains invalid device id %q", i, peer)
			}
		}
	}
	return nil
}

func normalizeOrigin(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.Contains(raw, "*") {
		return "", fmt.Errorf("invalid origin %q", raw)
	}
	u, err := url.Parse(strings.TrimSuffix(raw, "/"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%q is not an http(s) origin", raw)
	}
	if u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("%q must contain only scheme and host", raw)
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host), nil
}

func expandPath(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	if raw == "~" || strings.HasPrefix(raw, "~/") || strings.HasPrefix(raw, `~\`) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("resolve home directory: %w", err)
		}
		raw = filepath.Join(home, raw[1:])
	}
	abs, err := filepath.Abs(raw)
	if err != nil {
		return "", fmt.Errorf("resolve path %q: %w", raw, err)
	}
	return abs, nil
}
