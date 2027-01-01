import { encodeCbor, decodeCbor, type CborValue, asMap, getUint } from './cbor';
import { ClipKind } from './clipboard';

/** Mirrors core/protocol/content.go. Bits are ContentType values. */
export const ContentType = {
  Text: 0,
  Link: 1,
  HTML: 2,
  RichText: 3,
  Image: 4,
  File: 5,
  Color: 6,
} as const;

export const ContentTypeCount = 7;
export const ContentMaskAll = (1 << ContentTypeCount) - 1;

export const RejectReason = {
  ReceiveDisabled: 'receive_disabled',
  CatchUpDisabled: 'catch_up_disabled',
  SendDisabled: 'send_disabled',
  RecipientRemoved: 'recipient_removed',
} as const;

export function contentMaskAllows(mask: number, type: number): boolean {
  return Number.isInteger(mask) && type >= 0 && type < ContentTypeCount && ((mask >>> type) & 1) === 1;
}

const colorPattern = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$|^(?:rgb|rgba|hsl|hsla)\([^)]*\)$/;

// React Native exposes a URL constructor, but its protocol/host getters throw
// "not implemented". Keep URL classification dependency-free so a copied URL
// is still a link on a phone. This mirrors Go's net/url check: one token, an
// allowed scheme, //, and a non-empty authority (including an optional port).
const linkPattern = /^(?:https?|ftp):\/\/(?:[^/?#\s@]+@)?(?:\[[0-9a-fA-F:.]+\]|[^/?#\s:@]+)(?::\d*)?(?:[/?#]\S*)?$/i;

export function classifyText(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return ContentType.Text;
  // Match Go: structured colour syntax may contain spaces, so the colour
  // check must run before the "contains whitespace => plain text" fallback.
  if (colorPattern.test(trimmed)) return ContentType.Color;
  if (/\s/.test(trimmed)) return ContentType.Text;
  if (linkPattern.test(trimmed)) return ContentType.Link;
  return ContentType.Text;
}

export function contentTypeForClip(kind: number, payload?: Uint8Array): number {
  if (kind === ClipKind.HTML) return ContentType.HTML;
  if (kind === ClipKind.RTF) return ContentType.RichText;
  if (kind === ClipKind.ImagePNG) return ContentType.Image;
  if (kind === ClipKind.FileList || kind === ClipKind.Binary) return ContentType.File;
  if (kind === ClipKind.Text && payload) return classifyText(new TextDecoder().decode(payload));
  return ContentType.Text;
}

export function contentTypeName(type: number): string {
  switch (type) {
    case ContentType.Text:
      return 'text';
    case ContentType.Link:
      return 'link';
    case ContentType.HTML:
      return 'html';
    case ContentType.RichText:
      return 'rich_text';
    case ContentType.Image:
      return 'image';
    case ContentType.File:
      return 'file';
    case ContentType.Color:
      return 'color';
    default:
      return 'unknown';
  }
}

export function parseContentType(value: string): number | undefined {
  for (let type = 0; type < ContentTypeCount; type++) {
    if (contentTypeName(type) === value) return type;
  }
  return undefined;
}

export function receiveDisabledReason(type: number): string {
  return `${RejectReason.ReceiveDisabled}:${contentTypeName(type)}`;
}

export interface PeerPolicySnapshot {
  version: number;
  revision: number;
  sendMask: number;
  recvMask: number;
}

export function encodePeerPolicy(snapshot: PeerPolicySnapshot): Uint8Array {
  if (snapshot.version !== 1) throw new Error('peer policy: unsupported version');
  if ((snapshot.sendMask & ~ContentMaskAll) !== 0 || (snapshot.recvMask & ~ContentMaskAll) !== 0) {
    throw new Error('peer policy: unknown content bits');
  }
  return encodeCbor(
    new Map<number, CborValue>([
      [1, snapshot.version],
      [2, snapshot.revision],
      [3, snapshot.sendMask],
      [4, snapshot.recvMask],
    ]),
  );
}

export function decodePeerPolicy(data: Uint8Array): PeerPolicySnapshot {
  const map = asMap(decodeCbor(data));
  const byte = (key: number): number => {
    const value = getUint(map, key);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new Error('peer policy: value is not a byte');
    }
    return value;
  };
  const snapshot: PeerPolicySnapshot = {
    version: byte(1),
    revision: getUint(map, 2),
    sendMask: byte(3),
    recvMask: byte(4),
  };
  if (snapshot.version !== 1) throw new Error('peer policy: unsupported version');
  if ((snapshot.sendMask & ~ContentMaskAll) !== 0 || (snapshot.recvMask & ~ContentMaskAll) !== 0) {
    throw new Error('peer policy: unknown content bits');
  }
  return snapshot;
}
