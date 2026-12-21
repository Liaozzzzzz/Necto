import AsyncStorage from '@react-native-async-storage/async-storage';

export const DISMISSED_CLIPBOARD_KEY = 'necto.clipboard.dismissed.v1';
export const DISMISSED_CLIPBOARD_LIMIT = 2000;

/** Serialize dismissal writes so two quick choices cannot overwrite each other. */
let writeQueue: Promise<void> = Promise.resolve();

function parseSignatures(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<string>();
    for (const item of parsed) {
      if (typeof item === 'string' && item.length > 0) unique.add(item);
    }
    return [...unique].slice(0, DISMISSED_CLIPBOARD_LIMIT);
  } catch {
    return [];
  }
}

export async function loadDismissedClipboardSignatures(): Promise<Set<string>> {
  try {
    return new Set(
      parseSignatures(await AsyncStorage.getItem(DISMISSED_CLIPBOARD_KEY)),
    );
  } catch {
    return new Set();
  }
}

/**
 * Persist a "暂不同步" choice so the same clipboard is not offered again.
 * Entries are opaque content fingerprints; the clipboard itself is not kept.
 */
export function rememberDismissedClipboard(signature: string): Promise<void> {
  if (!signature) return Promise.resolve();
  const task = writeQueue
    .catch(() => undefined)
    .then(async () => {
      const current = parseSignatures(
        await AsyncStorage.getItem(DISMISSED_CLIPBOARD_KEY),
      );
      const next = [
        signature,
        ...current.filter(item => item !== signature),
      ].slice(0, DISMISSED_CLIPBOARD_LIMIT);
      await AsyncStorage.setItem(DISMISSED_CLIPBOARD_KEY, JSON.stringify(next));
    });
  writeQueue = task.catch(() => undefined);
  return task;
}
