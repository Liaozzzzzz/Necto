import { formatBytes } from '@/utils/format';

test('formats byte sizes with English unit symbols across scales', () => {
  expect(formatBytes(0)).toBe('0 B');
  expect(formatBytes(999)).toBe('999 B');
  expect(formatBytes(1536)).toBe('1.5 KB');
  expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
  expect(formatBytes(10 * 1024)).toBe('10 KB');
  expect(formatBytes(1024 ** 3)).toBe('1.0 GB');
  expect(formatBytes(1024 ** 4)).toBe('1.0 TB');
});
