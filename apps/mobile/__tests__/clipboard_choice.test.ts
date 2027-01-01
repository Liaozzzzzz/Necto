import { ClipKind } from '@necto/core-ts';
import { chooseClipboardContent, INLINE_CLIPBOARD_LIMIT } from '@/services/clipboard-choice';

test('prefers inline HTML over plain text and keeps the MIME hint', () => {
  const choice = chooseClipboardContent({ text: 'plain', html: '<b>rich</b>' });
  expect(choice?.kind).toBe(ClipKind.HTML);
  expect(choice?.mime).toBe('text/html');
  expect(choice?.historyText).toBe('plain');
  expect(new TextDecoder().decode(choice?.payload)).toBe('<b>rich</b>');
});

test('falls back to RTF then PNG then text when richer forms are too large', () => {
  const huge = 'x'.repeat(INLINE_CLIPBOARD_LIMIT + 1);
  const choice = chooseClipboardContent({ text: 'plain', html: huge, rtf: '{\\rtf1 hi}' });
  expect(choice?.kind).toBe(ClipKind.RTF);
  expect(choice?.mime).toBe('text/rtf');

  const png = chooseClipboardContent({ text: 'plain', pngBase64: 'iVBORw0KGgo=' });
  expect(png?.kind).toBe(ClipKind.ImagePNG);
  expect(png?.mime).toBe('image/png');
  expect(png?.payload.length).toBeGreaterThan(0);

  const text = chooseClipboardContent({ text: 'plain', html: huge });
  expect(text?.kind).toBe(ClipKind.Text);
  expect(new TextDecoder().decode(text?.payload)).toBe('plain');
});

test('returns null when the clipboard has no usable inline content', () => {
  expect(chooseClipboardContent({ text: null, html: '', rtf: '', pngBase64: '!!!' })).toBeNull();
});
