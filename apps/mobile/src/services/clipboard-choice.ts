import { ClipKind, decodeBase64, detectSensitiveText } from '@necto/core-ts';
import { t } from '@/i18n';

export const INLINE_CLIPBOARD_LIMIT = 256 * 1024;

export interface ClipboardReadValue {
  text: string | null;
  html?: string | null;
  rtf?: string | null;
  pngBase64?: string | null;
}

export interface ClipboardChoice {
  kind: number;
  payload: Uint8Array;
  mime: string;
  historyText: string;
}

/**
 * Apply the same text heuristics as the desktop capture path. Android's
 * system flag is handled by the native reader; this covers rich/text content
 * that is not marked by the OS.
 *
 * Behavior notes (see docs/clipboard.md and docs/security.md):
 *  - the native `IS_SENSITIVE` flag short-circuits before this runs.
 *  - the plain-text > HTML(stripped) > RTF(raw source) preference is part of
 *    the built-in semantics and must stay byte-for-byte equal to
 *    apps/desktop/sensitive.go; changing it needs new shared vectors. RTF is
 *    scanned as raw source.
 *  - an unavailable detector has to be treated as sensitive downstream, never
 *    as a miss.
 *
 * Note on sizing: INLINE_CLIPBOARD_LIMIT below only gates which representation
 * is *transported*. Detection runs on whatever the native reader returned, and
 * `readClipboard` does not truncate text.
 */
export function detectClipboardSensitivity(clip: ClipboardReadValue): { sensitive: boolean; rule?: string } {
  const text = clip.text ?? '';
  if (text) return detectSensitiveText(text);
  if (clip.html) return detectSensitiveText(clip.html.replace(/<[^>]*>/g, ' '));
  if (clip.rtf) return detectSensitiveText(clip.rtf);
  return { sensitive: false };
}

/**
 * Pick the richest inline representation the phone can send. HTML > RTF > PNG
 * > plain text; an over-limit or invalid representation falls through to the
 * next one rather than failing the whole send.
 */
export function chooseClipboardContent(clip: ClipboardReadValue): ClipboardChoice | null {
  const preview = clip.text ? [...clip.text].slice(0, 200).join('') : '';
  const fit = (kind: number, payload: Uint8Array, mime: string, label: string): ClipboardChoice | null => {
    if (payload.length === 0 || payload.length > INLINE_CLIPBOARD_LIMIT) return null;
    return { kind, payload, mime, historyText: preview || label };
  };
  if (clip.html) {
    const choice = fit(ClipKind.HTML, new TextEncoder().encode(clip.html), 'text/html', t('common:html-clipboard'));
    if (choice) return choice;
  }
  if (clip.rtf) {
    const choice = fit(ClipKind.RTF, new TextEncoder().encode(clip.rtf), 'text/rtf', t('common:rtf-clipboard'));
    if (choice) return choice;
  }
  if (clip.pngBase64) {
    try {
      const choice = fit(ClipKind.ImagePNG, decodeBase64(clip.pngBase64), 'image/png', t('common:png-image'));
      if (choice) return choice;
    } catch {
      // Malformed base64 falls through to the plain-text fallback.
    }
  }
  if (clip.text) {
    return {
      kind: ClipKind.Text,
      payload: new TextEncoder().encode(clip.text),
      mime: 'text/plain',
      historyText: preview,
    };
  }
  return null;
}
