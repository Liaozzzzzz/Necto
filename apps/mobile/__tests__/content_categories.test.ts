import type { HistoryEntry } from '@/services/serialization';
import { translate } from '@/i18n';
import { CONTENT_CATEGORY_LABELS, contentCategoryOf } from '@/utils/content';

const base: HistoryEntry = {
  id: 'entry',
  direction: 'local',
  kind: 'text',
  atMs: 0,
  text: 'content',
};

test('history entries use content category as their only type dimension', () => {
  expect(contentCategoryOf(base)).toBe('text');
  expect(contentCategoryOf({ ...base, clipKind: 'html' })).toBe('html');
  expect(contentCategoryOf({ ...base, clipKind: 'rtf' })).toBe('rtf');
  expect(contentCategoryOf({ ...base, clipKind: 'png' })).toBe('image');
  expect(contentCategoryOf({ ...base, text: 'https://example.com/note' })).toBe('link');
  expect(contentCategoryOf({ ...base, text: 'rgba(46, 107, 79, .8)' })).toBe('color');
  expect(
    contentCategoryOf({
      ...base,
      kind: 'file',
      name: 'report.pdf',
    }),
  ).toBe('file');
  expect(
    contentCategoryOf({
      ...base,
      kind: 'file',
      name: 'IMG_20261226.jpg',
      mime: 'image/jpeg',
    }),
  ).toBe('image');
  expect(
    contentCategoryOf({
      ...base,
      kind: 'file',
      name: 'screenshot.png',
    }),
  ).toBe('image');
  expect(
    contentCategoryOf({
      ...base,
      kind: 'file',
      name: 'download',
      mime: 'image/webp',
    }),
  ).toBe('image');
  expect(Object.values(CONTENT_CATEGORY_LABELS).map((label) => translate('zh-CN', label))).toEqual([
    '文本',
    '链接',
    'HTML',
    '富文本',
    '图片',
    '文件',
    '颜色',
  ]);
});
