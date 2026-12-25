export namespace main {
	
	export class HistoryEvent {
	    id: string;
	    kind: number;
	    preview: string;
	    size_bytes: number;
	    created_at_ms: number;
	    received_at_ms: number;
	    pinned: boolean;
	    apply_state: number;
	    applied_at_ms: number;
	    origin: string;
	    seq: number;
	    local: boolean;
	    sensitive: boolean;
	    sensitive_rule?: string;
	    degraded_from?: number;
	
	    static createFrom(source: any = {}) {
	        return new HistoryEvent(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.kind = source["kind"];
	        this.preview = source["preview"];
	        this.size_bytes = source["size_bytes"];
	        this.created_at_ms = source["created_at_ms"];
	        this.received_at_ms = source["received_at_ms"];
	        this.pinned = source["pinned"];
	        this.apply_state = source["apply_state"];
	        this.applied_at_ms = source["applied_at_ms"];
	        this.origin = source["origin"];
	        this.seq = source["seq"];
	        this.local = source["local"];
	        this.sensitive = source["sensitive"];
	        this.sensitive_rule = source["sensitive_rule"];
	        this.degraded_from = source["degraded_from"];
	    }
	}
	export class CaptureResult {
	    captured: boolean;
	    reason: string;
	    event?: HistoryEvent;
	
	    static createFrom(source: any = {}) {
	        return new CaptureResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.captured = source["captured"];
	        this.reason = source["reason"];
	        this.event = this.convertValues(source["event"], HistoryEvent);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ClearResult {
	    removed: number;
	
	    static createFrom(source: any = {}) {
	        return new ClearResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.removed = source["removed"];
	    }
	}
	export class DesktopSettings {
	    device_name: string;
	    clipboard_enabled: boolean;
	    poll_interval_ms: number;
	    autostart_enabled: boolean;
	    autostart_supported: boolean;
	    download_dir: string;
	    default_download_dir: string;
	    config_path: string;
	    data_dir: string;
	    hub_url: string;
	    hub_enabled: boolean;
	    retain_days: number;
	    retain_items: number;
	
	    static createFrom(source: any = {}) {
	        return new DesktopSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_name = source["device_name"];
	        this.clipboard_enabled = source["clipboard_enabled"];
	        this.poll_interval_ms = source["poll_interval_ms"];
	        this.autostart_enabled = source["autostart_enabled"];
	        this.autostart_supported = source["autostart_supported"];
	        this.download_dir = source["download_dir"];
	        this.default_download_dir = source["default_download_dir"];
	        this.config_path = source["config_path"];
	        this.data_dir = source["data_dir"];
	        this.hub_url = source["hub_url"];
	        this.hub_enabled = source["hub_enabled"];
	        this.retain_days = source["retain_days"];
	        this.retain_items = source["retain_items"];
	    }
	}
	export class DesktopStatus {
	    version: string;
	    device_id: string;
	    device_name: string;
	    platform: string;
	    paired: boolean;
	    revoked: boolean;
	    online: boolean;
	    transport: string;
	    epoch: number;
	    sync_available: boolean;
	    paused: boolean;
	    paused_until_ms: number;
	    clipboard_enabled: boolean;
	    clipboard_watching: boolean;
	    clipboard_poll_ms: number;
	    history_count: number;
	    pinned_count: number;
	    today_count: number;
	    last_capture_ms: number;
	    captures_this_run: number;
	    sensitive_skipped: number;
	    autostart_enabled: boolean;
	    autostart_supported: boolean;
	    tray_available: boolean;
	    config_path: string;
	    data_dir: string;
	    hub_url: string;
	    hub_enabled: boolean;
	    last_error: string;
	    sync_note: string;
	    reconnect_paused_until_ms: number;
	    lan_candidates: string[];
	    lan_devices: { device_id: string; address: string }[];
	
	    static createFrom(source: any = {}) {
	        return new DesktopStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.device_id = source["device_id"];
	        this.device_name = source["device_name"];
	        this.platform = source["platform"];
	        this.paired = source["paired"];
	        this.revoked = source["revoked"];
	        this.online = source["online"];
	        this.transport = source["transport"];
	        this.epoch = source["epoch"];
	        this.sync_available = source["sync_available"];
	        this.paused = source["paused"];
	        this.paused_until_ms = source["paused_until_ms"];
	        this.clipboard_enabled = source["clipboard_enabled"];
	        this.clipboard_watching = source["clipboard_watching"];
	        this.clipboard_poll_ms = source["clipboard_poll_ms"];
	        this.history_count = source["history_count"];
	        this.pinned_count = source["pinned_count"];
	        this.today_count = source["today_count"];
	        this.last_capture_ms = source["last_capture_ms"];
	        this.captures_this_run = source["captures_this_run"];
	        this.sensitive_skipped = source["sensitive_skipped"];
	        this.autostart_enabled = source["autostart_enabled"];
	        this.autostart_supported = source["autostart_supported"];
	        this.tray_available = source["tray_available"];
	        this.config_path = source["config_path"];
	        this.data_dir = source["data_dir"];
	        this.hub_url = source["hub_url"];
	        this.hub_enabled = source["hub_enabled"];
	        this.last_error = source["last_error"];
	        this.sync_note = source["sync_note"];
	        this.reconnect_paused_until_ms = source["reconnect_paused_until_ms"];
	        this.lan_candidates = source["lan_candidates"];
	        this.lan_devices = source["lan_devices"] ?? [];
	    }
	}
	export class FileHistoryItem {
	    transfer_id: string;
	    direction: string;
	    state: string;
	    name: string;
	    size_bytes: number;
	    mime: string;
	    bytes_done: number;
	    local_path: string;
	    sender: string;
	    sender_name: string;
	    error: string;
	    pinned: boolean;
	    created_at_ms: number;
	    updated_at_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new FileHistoryItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.transfer_id = source["transfer_id"];
	        this.direction = source["direction"];
	        this.state = source["state"];
	        this.name = source["name"];
	        this.size_bytes = source["size_bytes"];
	        this.mime = source["mime"];
	        this.bytes_done = source["bytes_done"];
	        this.local_path = source["local_path"];
	        this.sender = source["sender"];
	        this.sender_name = source["sender_name"];
	        this.error = source["error"];
	        this.pinned = source["pinned"];
	        this.created_at_ms = source["created_at_ms"];
	        this.updated_at_ms = source["updated_at_ms"];
	    }
	}
	export class FileHistoryQuery {
	    query: string;
	    direction: string;
	    status: string;
	    time_range: string;
	    limit: number;
	    offset: number;
	
	    static createFrom(source: any = {}) {
	        return new FileHistoryQuery(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.query = source["query"];
	        this.direction = source["direction"];
	        this.status = source["status"];
	        this.time_range = source["time_range"];
	        this.limit = source["limit"];
	        this.offset = source["offset"];
	    }
	}
	export class FileHistorySummary {
	    sent: number;
	    received: number;
	    active: number;
	    failed: number;
	
	    static createFrom(source: any = {}) {
	        return new FileHistorySummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.sent = source["sent"];
	        this.received = source["received"];
	        this.active = source["active"];
	        this.failed = source["failed"];
	    }
	}
	export class FileHistoryResult {
	    items: FileHistoryItem[];
	    total: number;
	    has_more: boolean;
	    summary: FileHistorySummary;
	
	    static createFrom(source: any = {}) {
	        return new FileHistoryResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], FileHistoryItem);
	        this.total = source["total"];
	        this.has_more = source["has_more"];
	        this.summary = this.convertValues(source["summary"], FileHistorySummary);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class HistoryFile {
	    name: string;
	    size: number;
	    available: boolean;
	
	    static createFrom(source: any = {}) {
	        return new HistoryFile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.size = source["size"];
	        this.available = source["available"];
	    }
	}
	export class HistoryDetail {
	    id: string;
	    kind: number;
	    preview: string;
	    size_bytes: number;
	    created_at_ms: number;
	    received_at_ms: number;
	    pinned: boolean;
	    apply_state: number;
	    applied_at_ms: number;
	    origin: string;
	    seq: number;
	    local: boolean;
	    sensitive: boolean;
	    sensitive_rule?: string;
	    degraded_from?: number;
	    text: string;
	    content_base64?: string;
	    files?: HistoryFile[];
	
	    static createFrom(source: any = {}) {
	        return new HistoryDetail(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.kind = source["kind"];
	        this.preview = source["preview"];
	        this.size_bytes = source["size_bytes"];
	        this.created_at_ms = source["created_at_ms"];
	        this.received_at_ms = source["received_at_ms"];
	        this.pinned = source["pinned"];
	        this.apply_state = source["apply_state"];
	        this.applied_at_ms = source["applied_at_ms"];
	        this.origin = source["origin"];
	        this.seq = source["seq"];
	        this.local = source["local"];
	        this.sensitive = source["sensitive"];
	        this.sensitive_rule = source["sensitive_rule"];
	        this.degraded_from = source["degraded_from"];
	        this.text = source["text"];
	        this.content_base64 = source["content_base64"];
	        this.files = this.convertValues(source["files"], HistoryFile);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class HistoryQuery {
	    query: string;
	    limit: number;
	    before_ms: number;
	    pinned_only: boolean;
	    kind?: number;
	    origin?: string;
	    since_ms?: number;
	    until_ms?: number;
	    exclude_sensitive?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new HistoryQuery(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.query = source["query"];
	        this.limit = source["limit"];
	        this.before_ms = source["before_ms"];
	        this.pinned_only = source["pinned_only"];
	        this.kind = source["kind"];
	        this.origin = source["origin"];
	        this.since_ms = source["since_ms"];
	        this.until_ms = source["until_ms"];
	        this.exclude_sensitive = source["exclude_sensitive"];
	    }
	}
	export class SettingsUpdate {
	    device_name: string;
	    clipboard_enabled: boolean;
	    poll_interval_ms: number;
	    autostart_enabled: boolean;
	    download_dir: string;
	
	    static createFrom(source: any = {}) {
	        return new SettingsUpdate(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_name = source["device_name"];
	        this.clipboard_enabled = source["clipboard_enabled"];
	        this.poll_interval_ms = source["poll_interval_ms"];
	        this.autostart_enabled = source["autostart_enabled"];
	        this.download_dir = source["download_dir"];
	    }
	}
	export class desktopDelivery {
	    peer_id: string;
	    peer_name: string;
	    state: string;
	    state_code: number;
	    attempts: number;
	    next_try_ms: number;
	    acked_at_ms: number;
	    reason?: string;
	    last_error?: string;
	    expires_at_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopDelivery(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.peer_id = source["peer_id"];
	        this.peer_name = source["peer_name"];
	        this.state = source["state"];
	        this.state_code = source["state_code"];
	        this.attempts = source["attempts"];
	        this.next_try_ms = source["next_try_ms"];
	        this.acked_at_ms = source["acked_at_ms"];
	        this.reason = source["reason"];
	        this.last_error = source["last_error"];
	        this.expires_at_ms = source["expires_at_ms"];
	    }
	}
	export class desktopDevice {
	    device_id: string;
	    name: string;
	    platform: number;
	    online: boolean;
	    local: boolean;
	    joined_at_ms: number;
	    last_seen_ms: number;
	    lan_address?: string;
	    lan_last_success_ms?: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopDevice(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_id = source["device_id"];
	        this.name = source["name"];
	        this.platform = source["platform"];
	        this.online = source["online"];
	        this.local = source["local"];
	        this.joined_at_ms = source["joined_at_ms"];
	        this.last_seen_ms = source["last_seen_ms"];
	        this.lan_address = source["lan_address"];
	        this.lan_last_success_ms = source["lan_last_success_ms"];
	    }
	}
	export class desktopFileVersion {
	    id: string;
	    path: string;
	    size_bytes: number;
	    hash: string;
	    reason: string;
	    created_at_ms: number;
	    trashed: boolean;
	    expires_at_ms: number;
	    restored_at_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopFileVersion(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.path = source["path"];
	        this.size_bytes = source["size_bytes"];
	        this.hash = source["hash"];
	        this.reason = source["reason"];
	        this.created_at_ms = source["created_at_ms"];
	        this.trashed = source["trashed"];
	        this.expires_at_ms = source["expires_at_ms"];
	        this.restored_at_ms = source["restored_at_ms"];
	    }
	}
	export class desktopFolder {
	    folder_id: string;
	    name: string;
	    path: string;
	    mode: string;
	    role: string;
	    file_count: number;
	    sync_bytes: number;
	    peer_count: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopFolder(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.folder_id = source["folder_id"];
	        this.name = source["name"];
	        this.path = source["path"];
	        this.mode = source["mode"];
	        this.role = source["role"];
	        this.file_count = source["file_count"];
	        this.sync_bytes = source["sync_bytes"];
	        this.peer_count = source["peer_count"];
	    }
	}
	export class desktopInvitation {
	    uri: string;
	    qr_data_url: string;
	    expires_at_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopInvitation(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.uri = source["uri"];
	        this.qr_data_url = source["qr_data_url"];
	        this.expires_at_ms = source["expires_at_ms"];
	    }
	}
	export class desktopNotification {
	    id: string;
	    app_name: string;
	    package: string;
	    title: string;
	    text: string;
	    posted_at_ms: number;
	    replyable: boolean;
	    origin: string;
	    origin_name: string;
	    received_at_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopNotification(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.app_name = source["app_name"];
	        this.package = source["package"];
	        this.title = source["title"];
	        this.text = source["text"];
	        this.posted_at_ms = source["posted_at_ms"];
	        this.replyable = source["replyable"];
	        this.origin = source["origin"];
	        this.origin_name = source["origin_name"];
	        this.received_at_ms = source["received_at_ms"];
	    }
	}
	export class desktopPairingPending {
	    device_id: string;
	    sas: string;
	
	    static createFrom(source: any = {}) {
	        return new desktopPairingPending(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_id = source["device_id"];
	        this.sas = source["sas"];
	    }
	}
	export class desktopPairingView {
	    device_id: string;
	    hub_url: string;
	    sas: string;
	    epoch: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopPairingView(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_id = source["device_id"];
	        this.hub_url = source["hub_url"];
	        this.sas = source["sas"];
	        this.epoch = source["epoch"];
	    }
	}
	export class desktopTransferResult {
	    path: string;
	    name: string;
	    transfer_id: string;
	
	    static createFrom(source: any = {}) {
	        return new desktopTransferResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.name = source["name"];
	        this.transfer_id = source["transfer_id"];
	    }
	}

}
