import {
  ClipKind,
  blake3Parts,
  encodeBase64,
  parsePairingURI,
} from '@necto/core-ts';
import type {ClipboardRead} from '@/services/native';
import {chooseClipboardContent} from '@/services/clipboard-choice';
import {toHex, type HistoryEntry} from '@/services/serialization';
import { t } from '@/i18n';

export interface ClipboardSyncCandidate {
  kind: number;
  kindLabel: string;
  /** Bounded text shown in the confirmation dialog. */
  preview: string;
  /** The confirmed snapshot, sent as-is even if the clipboard changes later. */
  clip: ClipboardRead;
  /** Opaque content fingerprint used to remember a "暂不同步" choice. */
  signature: string;
}

const KIND_LABELS: Record<number, string> = {
  [ClipKind.Text]: 'common:text-2',
  [ClipKind.HTML]: 'HTML',
  [ClipKind.RTF]: 'RTF',
  [ClipKind.ImagePNG]: 'common:png-image',
};

function historyKind(kind: number): HistoryEntry['clipKind'] | null {
  if (kind === ClipKind.HTML) return 'html';
  if (kind === ClipKind.RTF) return 'rtf';
  if (kind === ClipKind.ImagePNG) return 'png';
  return null;
}

/**
 * A clipboard snapshot worth offering to sync: readable, non-sensitive, and
 * not already present in the local clipboard history or previously dismissed.
 * Returned rich formats use the same "richest representation" rule as the
 * manual clipboard sender, so a successfully synced row always matches on the
 * next check.
 */
export function clipboardSyncCandidate(
  clip: ClipboardRead | null,
  history: HistoryEntry[],
  dismissed?: ReadonlySet<string>,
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

  const signature = `${choice.kind}:${toHex(blake3Parts(choice.payload))}`;
  if (dismissed?.has(signature)) return null;

  return {
    kind: choice.kind,
    kindLabel: t(KIND_LABELS[choice.kind] ?? 'common:clipboard-content'),
    preview: choice.historyText,
    clip,
    signature,
  };
}
