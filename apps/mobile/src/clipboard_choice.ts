import {ClipKind, decodeBase64} from '@necto/core-ts';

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
 * Pick the richest inline representation the phone can send. HTML > RTF > PNG
 * > plain text; an over-limit or invalid representation falls through to the
 * next one rather than failing the whole send.
 */
export function chooseClipboardContent(clip: ClipboardReadValue): ClipboardChoice | null {
  const preview = clip.text ? [...clip.text].slice(0, 200).join('') : '';
  const fit = (kind: number, payload: Uint8Array, mime: string, label: string): ClipboardChoice | null => {
    if (payload.length === 0 || payload.length > INLINE_CLIPBOARD_LIMIT) return null;
    return {kind, payload, mime, historyText: preview || label};
  };
  if (clip.html) {
    const choice = fit(ClipKind.HTML, new TextEncoder().encode(clip.html), 'text/html', 'HTML 剪贴板');
    if (choice) return choice;
  }
  if (clip.rtf) {
    const choice = fit(ClipKind.RTF, new TextEncoder().encode(clip.rtf), 'text/rtf', 'RTF 剪贴板');
    if (choice) return choice;
  }
  if (clip.pngBase64) {
    try {
      const choice = fit(ClipKind.ImagePNG, decodeBase64(clip.pngBase64), 'image/png', 'PNG 图片');
      if (choice) return choice;
    } catch {
      // Malformed base64 falls through to the plain-text fallback.
    }
  }
  if (clip.text) {
    return {kind: ClipKind.Text, payload: new TextEncoder().encode(clip.text), mime: 'text/plain', historyText: preview};
  }
  return null;
}
