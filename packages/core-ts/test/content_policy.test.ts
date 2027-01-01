import { describe, expect, it, vi } from 'vitest';
import {
  ContentType,
  classifyText,
  contentTypeForClip,
  encodePeerPolicy,
  decodePeerPolicy,
} from '../src/content_policy';
import { ClipKind } from '../src/clipboard';

describe('classifyText parity with Go', () => {
  it('keeps whitespace inside structured colour values', () => {
    expect(classifyText('rgba(10, 20, 30, 0.5)')).toBe(ContentType.Color);
    expect(classifyText('hsl(10, 20%, 30%)')).toBe(ContentType.Color);
    expect(classifyText('#aabbcc')).toBe(ContentType.Color);
  });

  it('only treats a bare single-token URL as a link', () => {
    expect(classifyText('https://example.com')).toBe(ContentType.Link);
    expect(classifyText('https://www.xxx.xx')).toBe(ContentType.Link);
    expect(classifyText('HTTPS://WWW.XXX.XX/path?q=1')).toBe(ContentType.Link);
    expect(classifyText('ftp://user:pass@example.com:21/file')).toBe(ContentType.Link);
    expect(classifyText('see https://example.com')).toBe(ContentType.Text);
    expect(classifyText('plain text')).toBe(ContentType.Text);
  });

  it("classifies links when React Native's URL getters are unavailable", () => {
    class IncompleteURL {
      constructor(_value: string) {}
      get protocol(): string {
        throw new Error('URL.protocol is not implemented');
      }
      get host(): string {
        throw new Error('URL.host is not implemented');
      }
    }
    vi.stubGlobal('URL', IncompleteURL);
    try {
      expect(classifyText('https://www.xxx.xx')).toBe(ContentType.Link);
      expect(classifyText('not a link')).toBe(ContentType.Text);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('maps payload kinds to the same seven bits', () => {
    expect(contentTypeForClip(ClipKind.HTML, new TextEncoder().encode('<p>x</p>'))).toBe(ContentType.HTML);
    expect(contentTypeForClip(ClipKind.RTF, new TextEncoder().encode('{\\rtf1}'))).toBe(ContentType.RichText);
    expect(contentTypeForClip(ClipKind.FileList, undefined)).toBe(ContentType.File);
  });
});

describe('peer policy snapshot round-trip', () => {
  it('keeps the Go wire keys and validation', () => {
    const snap = { version: 1, revision: 9, sendMask: 127, recvMask: 0b1000001 };
    expect(decodePeerPolicy(encodePeerPolicy(snap))).toEqual(snap);
    expect(() => encodePeerPolicy({ ...snap, sendMask: 128 })).toThrow();
  });
});
