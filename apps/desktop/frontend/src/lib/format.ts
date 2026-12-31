import { t } from "../i18n";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  const digits = unit === 1 && value < 10 ? 1 : unit === 1 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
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
  if (sameDay) return t("lib:format.today", {0: formatClock(ms)});
  if (date.getFullYear() === current.getFullYear()) {
    return t("lib:format.text", {0: date.getMonth() + 1, 1: date.getDate(), 2: formatClock(ms)});
  }
  return formatDateTime(ms);
}

export function formatRelativeTime(ms: number, now = Date.now()): string {
  if (!ms) return t("common:not-captured-yet");
  const diff = Math.max(0, now - ms);
  if (diff < MINUTE) return t("lib:format.just-now");
  if (diff < HOUR) return t("lib:format.min-ago", {0: Math.floor(diff / MINUTE)});
  if (diff < DAY) return t("lib:format.hr-ago", {0: Math.floor(diff / HOUR)});
  if (diff < 7 * DAY) return t("lib:format.days-ago", {count: Math.floor(diff / DAY), 0: Math.floor(diff / DAY)});
  return formatDateTime(ms);
}

export function formatPauseRemaining(untilMs: number, now = Date.now()): string {
  const remaining = untilMs - now;
  if (remaining <= 0) return t("lib:format.resuming-soon");
  const totalMinutes = Math.ceil(remaining / MINUTE);
  if (totalMinutes < 60) return t("lib:format.min", {0: totalMinutes});
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? t("lib:format.hr-min", {0: hours, 1: minutes}) : t("lib:format.hr", {0: hours});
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
      return platform || t("lib:format.unknown-platform");
  }
}

export function kindLabel(kind: number): string {
  switch (kind) {
    case 0:
      return t("common:text");
    case 1:
      return t("common:web-content-html");
    case 2:
      return t("common:rich-text-rtf");
    case 3:
      return t("common:image");
    case 4:
      return t("common:files");
    case 5:
      return t("lib:format.binary");
    default:
      return t("common:content");
  }
}

export function shortDeviceId(id: string): string {
  if (!id) return "—";
  return id.length <= 14 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}
