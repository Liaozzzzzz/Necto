import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DISMISSED_CLIPBOARD_KEY,
  DISMISSED_CLIPBOARD_LIMIT,
  loadDismissedClipboardSignatures,
  rememberDismissedClipboard,
} from '../src/clipboard_dismissals';

beforeEach(async () => {
  await AsyncStorage.clear();
});

test('remembered fingerprints survive a reload and are kept newest first', async () => {
  await rememberDismissedClipboard('text:first');
  await rememberDismissedClipboard('text:second');
  await rememberDismissedClipboard('text:second');

  expect([...(await loadDismissedClipboardSignatures())]).toEqual([
    'text:second',
    'text:first',
  ]);
});

test('serializes quick consecutive dismissals without losing either one', async () => {
  await Promise.all([
    rememberDismissedClipboard('text:a'),
    rememberDismissedClipboard('text:b'),
  ]);

  expect(await loadDismissedClipboardSignatures()).toEqual(
    new Set(['text:b', 'text:a']),
  );
});

test('ignores malformed stored values and caps the remembered list', async () => {
  await AsyncStorage.setItem(DISMISSED_CLIPBOARD_KEY, '{not json');
  expect((await loadDismissedClipboardSignatures()).size).toBe(0);

  const old = Array.from(
    {length: DISMISSED_CLIPBOARD_LIMIT},
    (_, index) => `text:old-${index}`,
  );
  await AsyncStorage.setItem(DISMISSED_CLIPBOARD_KEY, JSON.stringify(old));
  await rememberDismissedClipboard('text:new');

  const loaded = await loadDismissedClipboardSignatures();
  expect(loaded.size).toBe(DISMISSED_CLIPBOARD_LIMIT);
  expect(loaded.has('text:new')).toBe(true);
  expect(loaded.has(`text:old-${DISMISSED_CLIPBOARD_LIMIT - 1}`)).toBe(false);
});
