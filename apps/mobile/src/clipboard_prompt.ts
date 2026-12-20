import {ClipKind, encodeBase64, parsePairingURI} from '@necto/core-ts';
import type {ClipboardRead} from './native';
import {chooseClipboardContent} from './clipboard_choice';
import type {HistoryEntry} from './serialization';

export interface ClipboardSyncCandidate {
  kind: number;
  kindLabel: string;
  /** Bounded text shown in the confirmation dialog. */
  preview: string;
  /** The confirmed snapshot, sent as-is even if the clipboard changes later. */
  clip: ClipboardRead;
}

const KIND_LABELS: Record<number, string> = {
  [ClipKind.Text]: '文字',
  [ClipKind.HTML]: 'HTML',
  [ClipKind.RTF]: 'RTF',
  [ClipKind.ImagePNG]: 'PNG 图片',
};

function historyKind(kind: number): HistoryEntry['clipKind'] | null {
  if (kind === ClipKind.HTML) return 'html';
  if (kind === ClipKind.RTF) return 'rtf';
  if (kind === ClipKind.ImagePNG) return 'png';
  return null;
}

/**
 * A clipboard snapshot worth offering to sync: readable, non-sensitive, and
 * not already present in the local clipboard history. Returned rich formats
 * use the same "richest representation" rule as the manual clipboard sender,
 * so a successfully synced row always matches on the next check.
 */
export function clipboardSyncCandidate(
  clip: ClipboardRead | null,
  history: HistoryEntry[],
): ClipboardSyncCandidate | null {
  if (!clip || clip.sensitive) return null;
  const choice = chooseClipboardContent(clip);
  if (!choice) return null;

  const text = clip.text ?? '';
  if (choice.kind === ClipKind.Text) {
    const trimmed = text.trim();
    if (trimmed.length === 0) return null;
    try {
      parsePairingURI(trimmed);
      // A one-time pairing code is not clipboard history worth broadcasting.
      return null;
    } catch {
      // Ordinary clipboard text.
    }
  }

  let exists: boolean;
  if (choice.kind === ClipKind.Text) {
    exists = history.some(
      entry =>
        entry.kind === 'text' &&
        (entry.clipKind === undefined || entry.clipKind === 'text') &&
        entry.text === text,
    );
  } else {
    const kind = historyKind(choice.kind);
    const payloadBase64 = encodeBase64(choice.payload);
    exists = history.some(
      entry =>
        entry.kind === 'text' &&
        entry.clipKind === kind &&
        entry.payloadBase64 === payloadBase64,
    );
  }
  if (exists) return null;

  return {
    kind: choice.kind,
    kindLabel: KIND_LABELS[choice.kind] ?? '剪贴板内容',
    preview: choice.historyText,
    clip,
  };
}
