import {
  formatBytes,
  formatPauseRemaining,
  formatRelativeTime,
  formatShortDate,
  kindLabel,
  platformLabel,
  shortDeviceId,
} from "@/lib/format";

describe("desktop formatting helpers", () => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();

  it("formats byte sizes compactly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
    expect(formatBytes(10 * 1024)).toBe("10 KB");
    expect(formatBytes(1024 ** 3)).toBe("1.0 GB");
    expect(formatBytes(1024 ** 4)).toBe("1.0 TB");
  });

  it("formats relative times without future or invalid dates", () => {
    expect(formatRelativeTime(0, now)).toBe("尚未收录");
    expect(formatRelativeTime(now - 10_000, now)).toBe("刚刚");
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5 分钟前");
    expect(formatRelativeTime(now - 2 * 60 * 60_000, now)).toBe("2 小时前");
    expect(formatRelativeTime(now + 60_000, now)).toBe("刚刚");
  });

  it("formats today's short date and pause countdown", () => {
    expect(formatShortDate(new Date(2026, 11, 18, 9, 5).getTime(), now)).toBe("今天 09:05");
    expect(formatShortDate(new Date(2026, 10, 8, 9, 5).getTime(), now)).toBe("11 月 8 日 09:05");
    expect(formatPauseRemaining(now + 59 * 60_000, now)).toBe("59 分钟");
    expect(formatPauseRemaining(now + 61 * 60_000, now)).toBe("1 小时 1 分钟");
    expect(formatPauseRemaining(now - 1, now)).toBe("即将恢复");
  });

  it("maps platform, kind and device identifiers", () => {
    expect(platformLabel("windows")).toBe("Windows");
    expect(platformLabel("darwin")).toBe("macOS");
    expect(platformLabel("plan9")).toBe("plan9");
    expect(kindLabel(0)).toBe("文本");
    expect(kindLabel(9)).toBe("内容");
    expect(shortDeviceId("0123456789abcdef0123456789abcdef")).toBe("01234567…cdef");
  });
});
