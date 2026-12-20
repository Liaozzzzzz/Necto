const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatClock(ms: number): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatDateTime(ms: number): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${formatClock(ms)}`;
}

export function formatShortDate(ms: number, now = Date.now()): string {
  if (!ms) return "—";
  const date = new Date(ms);
  const current = new Date(now);
  const sameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate();
  if (sameDay) return `今天 ${formatClock(ms)}`;
  if (date.getFullYear() === current.getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${formatClock(ms)}`;
  }
  return formatDateTime(ms);
}

export function formatRelativeTime(ms: number, now = Date.now()): string {
  if (!ms) return "尚未收录";
  const diff = Math.max(0, now - ms);
  if (diff < MINUTE) return "刚刚";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} 小时前`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} 天前`;
  return formatDateTime(ms);
}

export function formatPauseRemaining(untilMs: number, now = Date.now()): string {
  const remaining = untilMs - now;
  if (remaining <= 0) return "即将恢复";
  const totalMinutes = Math.ceil(remaining / MINUTE);
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

export function platformLabel(platform: string): string {
  switch (platform.toLowerCase()) {
    case "windows":
      return "Windows";
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return platform || "未知平台";
  }
}

export function kindLabel(kind: number): string {
  switch (kind) {
    case 0:
      return "文本";
    case 1:
      return "网页内容（HTML）";
    case 2:
      return "富文本（RTF）";
    case 3:
      return "图片";
    case 4:
      return "文件";
    case 5:
      return "二进制";
    default:
      return "内容";
  }
}

export function shortDeviceId(id: string): string {
  if (!id) return "—";
  return id.length <= 14 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}
