import { describe, expect, it } from 'vitest';
import {
  actionLabel,
  bodyTypeLabel,
  formatBytes,
  formatPercent,
  formatPercentLabel,
  formatRelativeTime,
  formatUptime,
  platformLabel,
  shortId,
} from '@/lib/format';

describe('format helpers', () => {
  it('formats binary byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.00 KiB');
    expect(formatBytes(1536)).toBe('1.50 KiB');
    expect(formatBytes(20 * 1024 ** 3)).toBe('20.0 GiB');
  });

  it('clamps percentages and avoids false precision', () => {
    expect(formatPercent(5, 10)).toBe(50);
    expect(formatPercent(50, 10)).toBe(100);
    expect(formatPercent(0, 0)).toBe(0);
    expect(formatPercentLabel(1, 10_000)).toBe('<0.1%');
    expect(formatPercentLabel(5, 10)).toBe('50%');
  });

  it('formats relative time from the supplied clock', () => {
    const now = 1_000_000_000;
    expect(formatRelativeTime(now - 10_000, now)).toBe('刚刚');
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5 分钟前');
    expect(formatRelativeTime(now - 2 * 60 * 60_000, now)).toBe('2 小时前');
    expect(formatRelativeTime(null, now)).toBe('从未');
  });

  it('formats uptime and short ids', () => {
    expect(formatUptime(500)).toBe('不到 1 秒');
    expect(formatUptime(3 * 86_400_000 + 2 * 3_600_000)).toBe('3 天 2 小时');
    expect(shortId('0123456789abcdef', 8)).toBe('01234567…');
    expect(shortId('abc', 8)).toBe('abc');
  });

  it('maps protocol labels without inventing names', () => {
    expect(platformLabel(4)).toBe('服务器');
    expect(platformLabel(5)).toBe('浏览器');
    expect(platformLabel(99)).toBe('未知平台');
    expect(bodyTypeLabel(0x10)).toBe('剪贴板片段');
    expect(bodyTypeLabel(0x62)).toBe('内容状态');
    expect(bodyTypeLabel(0x99)).toBe('其他消息');
    for (const type of [0x20, 0x21, 0x23, 0x24]) {
      expect(bodyTypeLabel(type)).toBe('文件投递');
    }
    expect(actionLabel('admin.login.ok')).toBe('管理员登录成功');
    expect(actionLabel('custom.event')).toBe('其他操作');
  });
});
