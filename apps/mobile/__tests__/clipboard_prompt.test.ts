import {ClipKind, encodeBase64, encodePairingURI} from '@necto/core-ts';
import {clipboardSyncCandidate} from '@/services/clipboard-prompt';
import type {ClipboardRead} from '@/services/native';
import type {HistoryEntry} from '@/services/serialization';

function read(overrides: Partial<ClipboardRead> = {}): ClipboardRead {
  return {hasText: true, sensitive: false, text: 'hello', ...overrides};
}

function textEntry(text: string): HistoryEntry {
  return {id: 'row', direction: 'out', kind: 'text', text, atMs: 1};
}

test('returns a candidate for clipboard text that is not in recent history', () => {
  const candidate = clipboardSyncCandidate(read(), [
    textEntry('something else'),
  ]);
  expect(candidate).toMatchObject({
    kind: ClipKind.Text,
    kindLabel: '文字',
    preview: 'hello',
  });
  expect(candidate?.clip.text).toBe('hello');
});

test('compares the whole text, not the 200-character preview', () => {
  const long = 'a'.repeat(500);
  const candidate = clipboardSyncCandidate(read({text: long}), []);
  expect(candidate?.preview.length).toBe(200);
  expect(
    clipboardSyncCandidate(read({text: long}), [textEntry(long)]),
  ).toBeNull();
});

test('does not offer rich content whose exact payload is already in history', () => {
  const html = '<b>rich</b>';
  const entry: HistoryEntry = {
    id: 'rich-row',
    direction: 'in',
    kind: 'text',
    clipKind: 'html',
    payloadBase64: encodeBase64(new TextEncoder().encode(html)),
    text: 'rich',
    atMs: 1,
  };
  expect(
    clipboardSyncCandidate(read({text: 'rich', html}), [entry]),
  ).toBeNull();
  expect(
    clipboardSyncCandidate(read({text: 'rich', html: '<i>changed</i>'}), [
      entry,
    ]),
  ).not.toBeNull();
});

test('checks the representation that would actually be sent', () => {
  const html = '<b>rich</b>';
  const htmlEntry: HistoryEntry = {
    id: 'rich-row',
    direction: 'out',
    kind: 'text',
    clipKind: 'html',
    payloadBase64: encodeBase64(new TextEncoder().encode(html)),
    text: 'rich',
    atMs: 1,
  };
  // The plain-text history row matches, but the richer current clipboard is new.
  expect(
    clipboardSyncCandidate(read({text: 'rich', html}), [textEntry('rich')]),
  ).not.toBeNull();
  // A matching rich row is enough even when no plain-text row exists.
  expect(
    clipboardSyncCandidate(read({text: 'rich', html}), [htmlEntry]),
  ).toBeNull();
});

test('offers an image-only clipboard using its PNG label', () => {
  const candidate = clipboardSyncCandidate(
    read({hasText: false, text: null, pngBase64: 'iVBORw0KGgo='}),
    [],
  );
  expect(candidate?.kind).toBe(ClipKind.ImagePNG);
  expect(candidate?.kindLabel).toBe('PNG 图片');
});

test('skips sensitive, blank and unusable clipboards', () => {
  expect(clipboardSyncCandidate(null, [])).toBeNull();
  expect(clipboardSyncCandidate(read({sensitive: true}), [])).toBeNull();
  expect(clipboardSyncCandidate(read({text: '   \n'}), [])).toBeNull();
  expect(
    clipboardSyncCandidate(read({hasText: false, text: null}), []),
  ).toBeNull();
});

test('does not offer a one-time pairing code for syncing', () => {
  const pairingCode = encodePairingURI({
    groupId: new Uint8Array(16).fill(1),
    inviterDeviceId: new Uint8Array(16).fill(2),
    token: new Uint8Array(32).fill(3),
    expiresAtMs: Date.now() + 60_000,
  });
  expect(clipboardSyncCandidate(read({text: pairingCode}), [])).toBeNull();
});

test('gives the same clipboard a stable content fingerprint', () => {
  const first = clipboardSyncCandidate(read({text: '同一个内容'}), []);
  const second = clipboardSyncCandidate(read({text: '同一个内容'}), [
    textEntry('别的记录'),
  ]);
  expect(first?.signature).toBeTruthy();
  expect(first?.signature).toBe(second?.signature);
  expect(first?.signature).not.toBe(
    clipboardSyncCandidate(read({text: '另一个内容'}), [])?.signature,
  );
  expect(first?.signature).not.toBe(
    clipboardSyncCandidate(read({text: '同一个内容', html: '<b>x</b>'}), [])
      ?.signature,
  );
});

test('does not offer clipboard content whose fingerprint was dismissed', () => {
  const candidate = clipboardSyncCandidate(read({text: '暂不同步的内容'}), []);
  const dismissed = new Set([candidate!.signature]);

  expect(
    clipboardSyncCandidate(read({text: '暂不同步的内容'}), [], dismissed),
  ).toBeNull();
  expect(
    clipboardSyncCandidate(read({text: '新的内容'}), [], dismissed),
  ).not.toBeNull();
});
