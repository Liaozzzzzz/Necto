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
	    sent_by_user?: boolean;
	    sent_to_device?: boolean;
	    delivery_state?: string;
	    delivery_reason?: string;
	    delivery_total?: number;
	    delivery_delivered?: number;
	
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
	        this.sent_by_user = source["sent_by_user"];
	        this.sent_to_device = source["sent_to_device"];
	        this.delivery_state = source["delivery_state"];
	        this.delivery_reason = source["delivery_reason"];
	        this.delivery_total = source["delivery_total"];
	        this.delivery_delivered = source["delivery_delivered"];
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
	export class DayCount {
	    day_start_ms: number;
	    count: number;
	
	    static createFrom(source: any = {}) {
	        return new DayCount(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.day_start_ms = source["day_start_ms"];
	        this.count = source["count"];
	    }
	}
	export class DesktopDeliveryCopy {
	    state: string;
	    reason?: string;
	    updated_at_ms: number;
	    retry_count?: number;
	
	    static createFrom(source: any = {}) {
	        return new DesktopDeliveryCopy(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.reason = source["reason"];
	        this.updated_at_ms = source["updated_at_ms"];
	        this.retry_count = source["retry_count"];
	    }
	}
	export class DesktopDeliveryPeer {
	    state: string;
	    reason?: string;
	    updated_at_ms: number;
	    retry_count?: number;
	    copies?: Record<string, DesktopDeliveryCopy>;
	
	    static createFrom(source: any = {}) {
	        return new DesktopDeliveryPeer(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.reason = source["reason"];
	        this.updated_at_ms = source["updated_at_ms"];
	        this.retry_count = source["retry_count"];
	        this.copies = this.convertValues(source["copies"], DesktopDeliveryCopy, true);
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
	export class DesktopFileTarget {
	    peer_id: string;
	    peer_name: string;
	    state: string;
	    reason?: string;
	    retry_count?: number;
	    updated_at_ms: number;
	    bytes_done: number;
	    transfer_ids?: string[];
	
	    static createFrom(source: any = {}) {
	        return new DesktopFileTarget(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.peer_id = source["peer_id"];
	        this.peer_name = source["peer_name"];
	        this.state = source["state"];
	        this.reason = source["reason"];
	        this.retry_count = source["retry_count"];
	        this.updated_at_ms = source["updated_at_ms"];
	        this.bytes_done = source["bytes_done"];
	        this.transfer_ids = source["transfer_ids"];
	    }
	}
	export class DesktopLanNetwork {
	    id: string;
	    name: string;
	    kind: string;
	    addresses: string[];
	    selected: boolean;
	    up: boolean;
	
	    static createFrom(source: any = {}) {
	        return new DesktopLanNetwork(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.kind = source["kind"];
	        this.addresses = source["addresses"];
	        this.selected = source["selected"];
	        this.up = source["up"];
	    }
	}
	export class DesktopLanSettings {
	    enabled: boolean;
	    networks: DesktopLanNetwork[];
	    port: number;
	
	    static createFrom(source: any = {}) {
	        return new DesktopLanSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.networks = this.convertValues(source["networks"], DesktopLanNetwork);
	        this.port = source["port"];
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
	export class DesktopLanSettingsUpdate {
	    enabled: boolean;
	    network_ids: string[];
	
	    static createFrom(source: any = {}) {
	        return new DesktopLanSettingsUpdate(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.enabled = source["enabled"];
	        this.network_ids = source["network_ids"];
	    }
	}
	export class DesktopPeerPermissions {
	    device_id: string;
	    send_mask: number;
	    receive_mask: number;
	    send_enabled: boolean;
	    receive_enabled: boolean;
	    remote_send_mask: number;
	    remote_recv_mask: number;
	
	    static createFrom(source: any = {}) {
	        return new DesktopPeerPermissions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_id = source["device_id"];
	        this.send_mask = source["send_mask"];
	        this.receive_mask = source["receive_mask"];
	        this.send_enabled = source["send_enabled"];
	        this.receive_enabled = source["receive_enabled"];
	        this.remote_send_mask = source["remote_send_mask"];
	        this.remote_recv_mask = source["remote_recv_mask"];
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
	    auto_apply_max_age_minutes: number;
	    max_concurrent_incoming: number;
	    max_concurrent_outgoing: number;
	    max_file_bytes: number;
	    upload_policy: string;
	    auto_accept: boolean;
	    catch_up_enabled: boolean;
	    file_retry_count: number;
	    spool_max_bytes: number;
	    spool_ttl_hours: number;
	    spool_used_bytes: number;
	    spool_reclaimable_bytes: number;
	    spool_last_cleanup_ms: number;
	    spool_over_limit: boolean;
	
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
	        this.auto_apply_max_age_minutes = source["auto_apply_max_age_minutes"];
	        this.max_concurrent_incoming = source["max_concurrent_incoming"];
	        this.max_concurrent_outgoing = source["max_concurrent_outgoing"];
	        this.max_file_bytes = source["max_file_bytes"];
	        this.upload_policy = source["upload_policy"];
	        this.auto_accept = source["auto_accept"];
	        this.catch_up_enabled = source["catch_up_enabled"];
	        this.file_retry_count = source["file_retry_count"];
	        this.spool_max_bytes = source["spool_max_bytes"];
	        this.spool_ttl_hours = source["spool_ttl_hours"];
	        this.spool_used_bytes = source["spool_used_bytes"];
	        this.spool_reclaimable_bytes = source["spool_reclaimable_bytes"];
	        this.spool_last_cleanup_ms = source["spool_last_cleanup_ms"];
	        this.spool_over_limit = source["spool_over_limit"];
	    }
	}
	export class DesktopSyncPermissions {
	    send_mask: number;
	    receive_mask: number;
	
	    static createFrom(source: any = {}) {
	        return new DesktopSyncPermissions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.send_mask = source["send_mask"];
	        this.receive_mask = source["receive_mask"];
	    }
	}
	export class LanCandidate {
	    device_id: string;
	    address: string;
	    name?: string;
	
	    static createFrom(source: any = {}) {
	        return new LanCandidate(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_id = source["device_id"];
	        this.address = source["address"];
	        this.name = source["name"];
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
	    local_only: boolean;
	    local_ready: boolean;
	    server_access_state: string;
	    lan_devices: LanCandidate[];
	    today_text_count: number;
	    daily_counts: DayCount[];
	    sync_permissions: DesktopSyncPermissions;
	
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
	        this.local_only = source["local_only"];
	        this.local_ready = source["local_ready"];
	        this.server_access_state = source["server_access_state"];
	        this.lan_devices = this.convertValues(source["lan_devices"], LanCandidate);
	        this.today_text_count = source["today_text_count"];
	        this.daily_counts = this.convertValues(source["daily_counts"], DayCount);
	        this.sync_permissions = this.convertValues(source["sync_permissions"], DesktopSyncPermissions);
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
	
	export class FileHistoryItem {
	    transfer_id: string;
	    transfer_ids?: string[];
	    direction: string;
	    receive_state?: string;
	    origin_id?: string;
	    origin_device?: string;
	    group_id?: string;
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
	    targets?: DesktopFileTarget[];
	    delivery_state?: string;
	    delivery_reason?: string;
	    delivery_peers?: Record<string, DesktopDeliveryPeer>;
	
	    static createFrom(source: any = {}) {
	        return new FileHistoryItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.transfer_id = source["transfer_id"];
	        this.transfer_ids = source["transfer_ids"];
	        this.direction = source["direction"];
	        this.receive_state = source["receive_state"];
	        this.origin_id = source["origin_id"];
	        this.origin_device = source["origin_device"];
	        this.group_id = source["group_id"];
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
	        this.targets = this.convertValues(source["targets"], DesktopFileTarget);
	        this.delivery_state = source["delivery_state"];
	        this.delivery_reason = source["delivery_reason"];
	        this.delivery_peers = this.convertValues(source["delivery_peers"], DesktopDeliveryPeer, true);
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
	    sent_by_user?: boolean;
	    sent_to_device?: boolean;
	    delivery_state?: string;
	    delivery_reason?: string;
	    delivery_total?: number;
	    delivery_delivered?: number;
	    text: string;
	    content_base64?: string;
	    files?: HistoryFile[];
	    delivery_peers?: Record<string, DesktopDeliveryPeer>;
	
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
	        this.sent_by_user = source["sent_by_user"];
	        this.sent_to_device = source["sent_to_device"];
	        this.delivery_state = source["delivery_state"];
	        this.delivery_reason = source["delivery_reason"];
	        this.delivery_total = source["delivery_total"];
	        this.delivery_delivered = source["delivery_delivered"];
	        this.text = source["text"];
	        this.content_base64 = source["content_base64"];
	        this.files = this.convertValues(source["files"], HistoryFile);
	        this.delivery_peers = this.convertValues(source["delivery_peers"], DesktopDeliveryPeer, true);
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
	    retain_days?: number;
	    retain_items?: number;
	    auto_apply_max_age_minutes: number;
	    max_concurrent_incoming: number;
	    max_concurrent_outgoing?: number;
	    max_file_bytes?: number;
	    upload_policy?: string;
	    auto_accept?: boolean;
	    catch_up_enabled?: boolean;
	    file_retry_count?: number;
	    spool_max_bytes?: number;
	    spool_ttl_hours?: number;
	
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
	        this.retain_days = source["retain_days"];
	        this.retain_items = source["retain_items"];
	        this.auto_apply_max_age_minutes = source["auto_apply_max_age_minutes"];
	        this.max_concurrent_incoming = source["max_concurrent_incoming"];
	        this.max_concurrent_outgoing = source["max_concurrent_outgoing"];
	        this.max_file_bytes = source["max_file_bytes"];
	        this.upload_policy = source["upload_policy"];
	        this.auto_accept = source["auto_accept"];
	        this.catch_up_enabled = source["catch_up_enabled"];
	        this.file_retry_count = source["file_retry_count"];
	        this.spool_max_bytes = source["spool_max_bytes"];
	        this.spool_ttl_hours = source["spool_ttl_hours"];
	    }
	}
	export class desktopDelivery {
	    peer_id: string;
	    peer_name: string;
	    state: string;
	    reason?: string;
	    updated_at_ms: number;
	    retry_count?: number;
	    next_try_ms?: number;
	    acked_at_ms?: number;
	    last_error?: string;
	    expires_at_ms?: number;
	    route_transport?: string;
	    route_state?: string;
	    last_route_transport?: string;
	    copies?: Record<string, DesktopDeliveryCopy>;
	
	    static createFrom(source: any = {}) {
	        return new desktopDelivery(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.peer_id = source["peer_id"];
	        this.peer_name = source["peer_name"];
	        this.state = source["state"];
	        this.reason = source["reason"];
	        this.updated_at_ms = source["updated_at_ms"];
	        this.retry_count = source["retry_count"];
	        this.next_try_ms = source["next_try_ms"];
	        this.acked_at_ms = source["acked_at_ms"];
	        this.last_error = source["last_error"];
	        this.expires_at_ms = source["expires_at_ms"];
	        this.route_transport = source["route_transport"];
	        this.route_state = source["route_state"];
	        this.last_route_transport = source["last_route_transport"];
	        this.copies = this.convertValues(source["copies"], DesktopDeliveryCopy, true);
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
	export class desktopDeviceRoute {
	    group_id: string;
	    transport: string;
	    state: string;
	    source?: string;
	    last_ok_ms?: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopDeviceRoute(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.group_id = source["group_id"];
	        this.transport = source["transport"];
	        this.state = source["state"];
	        this.source = source["source"];
	        this.last_ok_ms = source["last_ok_ms"];
	    }
	}
	export class desktopDeviceAccess {
	    group_id: string;
	    kind: string;
	    state: string;
	
	    static createFrom(source: any = {}) {
	        return new desktopDeviceAccess(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.group_id = source["group_id"];
	        this.kind = source["kind"];
	        this.state = source["state"];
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
	    server_online: boolean;
	    direct_online: boolean;
	    lan_discovered?: boolean;
	    send_mask: number;
	    receive_mask: number;
	    send_enabled: boolean;
	    receive_enabled: boolean;
	    remote_send_mask: number;
	    remote_recv_mask: number;
	    via_server: boolean;
	    via_lan: boolean;
	    accesses: desktopDeviceAccess[];
	    routes: desktopDeviceRoute[];
	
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
	        this.server_online = source["server_online"];
	        this.direct_online = source["direct_online"];
	        this.lan_discovered = source["lan_discovered"];
	        this.send_mask = source["send_mask"];
	        this.receive_mask = source["receive_mask"];
	        this.send_enabled = source["send_enabled"];
	        this.receive_enabled = source["receive_enabled"];
	        this.remote_send_mask = source["remote_send_mask"];
	        this.remote_recv_mask = source["remote_recv_mask"];
	        this.via_server = source["via_server"];
	        this.via_lan = source["via_lan"];
	        this.accesses = this.convertValues(source["accesses"], desktopDeviceAccess);
	        this.routes = this.convertValues(source["routes"], desktopDeviceRoute);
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
	export class desktopPairRequest {
	    device_id: string;
	    name: string;
	    requested_at_ms: number;
	
	    static createFrom(source: any = {}) {
	        return new desktopPairRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.device_id = source["device_id"];
	        this.name = source["name"];
	        this.requested_at_ms = source["requested_at_ms"];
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

export namespace spool {
	
	export class Report {
	    used_bytes: number;
	    max_bytes: number;
	    reclaimable_bytes: number;
	    last_cleanup_ms: number;
	    freed_bytes?: number;
	    deleted_chunks?: number;
	    over_limit: boolean;
	    expired_chunks?: number;
	    terminal_chunks?: number;
	    orphan_chunks?: number;
	
	    static createFrom(source: any = {}) {
	        return new Report(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.used_bytes = source["used_bytes"];
	        this.max_bytes = source["max_bytes"];
	        this.reclaimable_bytes = source["reclaimable_bytes"];
	        this.last_cleanup_ms = source["last_cleanup_ms"];
	        this.freed_bytes = source["freed_bytes"];
	        this.deleted_chunks = source["deleted_chunks"];
	        this.over_limit = source["over_limit"];
	        this.expired_chunks = source["expired_chunks"];
	        this.terminal_chunks = source["terminal_chunks"];
	        this.orphan_chunks = source["orphan_chunks"];
	    }
	}

}

