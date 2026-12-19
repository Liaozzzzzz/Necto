export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  const digits = exponent === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[exponent]}`;
}

export function formatPercent(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) return 0;
  return Math.min(100, Math.max(0, (part / total) * 100));
}

export function formatPercentLabel(part: number, total: number): string {
  const value = formatPercent(part, total);
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value.toFixed(value >= 10 ? 0 : 1)}%`;
}

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatDateTime(ts: number | null | undefined): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts) || ts <= 0) return "—";
  return dateTimeFormatter.format(new Date(ts)).replaceAll("/", "-");
}

export function formatRelativeTime(ts: number | null | undefined, now = Date.now()): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts) || ts <= 0) return "从未";
  const diff = Math.max(0, now - ts);
  if (diff < 45_000) return "刚刚";
  if (diff < 60 * 60_000) return `${Math.max(1, Math.round(diff / 60_000))} 分钟前`;
  if (diff < 24 * 60 * 60_000) return `${Math.round(diff / (60 * 60_000))} 小时前`;
  if (diff < 30 * 24 * 60 * 60_000) return `${Math.round(diff / (24 * 60 * 60_000))} 天前`;
  return formatDateTime(ts);
}

export function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return "不到 1 秒";
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${Math.max(1, minutes)} 分钟`;
}

export function shortId(value: string, length = 10): string {
  if (!value) return "—";
  return value.length <= length ? value : `${value.slice(0, length)}…`;
}

const platformLabels: Record<number, string> = {
  0: "Windows",
  1: "macOS",
  2: "Linux",
  3: "Android",
  4: "NAS",
  5: "Web",
};

export function platformLabel(platform: number): string {
  return platformLabels[platform] ?? `平台 ${platform}`;
}

const bodyTypeLabels: Record<number, string> = {
  0x10: "剪贴板片段",
  0x11: "剪贴板回执",
  0x1a: "队列确认",
  0x1b: "队列拒收",
  0x20: "文件投递",
  // FileAccept/FileDone/FileCancel are protocol steps inside one logical file
  // delivery. The queue UI always shows the merged type; per-device detail
  // renders these as 受理/完成/取消 operations instead.
  0x21: "文件投递",
  0x23: "文件投递",
  0x24: "文件投递",
  0x30: "设备列表",
  0x31: "心跳",
  0x32: "心跳回应",
  0x40: "错误",
  0x50: "密钥分发",
  0x53: "密钥回执",
};

export function bodyTypeLabel(type: number): string {
  return bodyTypeLabels[type] ?? `消息 0x${type.toString(16).padStart(2, "0")}`;
}

const actionLabels: Record<string, string> = {
  "admin.login.ok": "管理员登录成功",
  "admin.login.fail": "管理员登录失败",
  "admin.logout": "管理员退出",
  "admin.account.add": "创建管理员",
  "admin.account.disable": "停用管理员",
  "admin.account.enable": "启用管理员",
  "admin.passwd.change": "修改管理员口令",
  "web.unlock": "Web 成员解锁",
  "web.clip_put": "Web 发送剪贴板",
  "web.file_offer": "Web 发送文件",
  "device.remove": "移除设备",
  "device.revoke": "撤销设备",
  "key.rotate": "轮换密钥",
  "key.grant": "分发密钥",
};

export function actionLabel(action: string): string {
  return actionLabels[action] ?? action;
}

export function resultLabel(result: string): string {
  switch (result) {
    case "ok":
      return "成功";
    case "invalid_credentials":
      return "凭据无效";
    case "fail":
      return "失败";
    default:
      return result || "—";
  }
}
