import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  decodeFileOffer,
  decodeItemState,
  encodeFileOffer,
  encodeItemState,
  ItemStateOp,
  type FileOffer,
  type ItemState,
} from '../src';

type Hex = string;

function hexBytes(value: Hex): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'hex'));
}

function load<T>(name: string): T {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(`../../../tests/vectors/${name}`, import.meta.url)), 'utf8'),
  ) as T;
}

function hex(value: Uint8Array): string {
  return Buffer.from(value).toString('hex');
}

describe('multi-group golden vectors', () => {
  it('ItemState body round-trips byte-for-byte', () => {
    const v = load<{
      origin_id_hex: string;
      origin_device_hex: string;
      op: number;
      lamport: number;
      actor_hex: string;
      action_id_hex: string;
      body_hex: string;
    }>('itemstate-01.json');
    const state: ItemState = {
      originId: hexBytes(v.origin_id_hex),
      originDevice: hexBytes(v.origin_device_hex),
      op: ItemStateOp.Pin,
      lamport: v.lamport,
      actor: hexBytes(v.actor_hex),
      actionId: hexBytes(v.action_id_hex),
    };
    expect(v.op).toBe(ItemStateOp.Pin);
    expect(hex(encodeItemState(state))).toBe(v.body_hex);
    const decoded = decodeItemState(hexBytes(v.body_hex));
    expect(decoded.originDevice).toEqual(state.originDevice);
    expect(decoded.actor).toEqual(state.actor);
    expect(hex(encodeItemState(decoded))).toBe(v.body_hex);
  });

  it('FileOffer origin_id/content_id round-trips byte-for-byte', () => {
    const v = load<{
      transfer_id_hex: string;
      name: string;
      size: number;
      mime: string;
      manifest_digest_hex: string;
      chunk_count: number;
      compress: number;
      mode: number;
      keep_seed: boolean;
      ttl_ms: number;
      origin_id_hex: string;
      content_id_hex: string;
      body_hex: string;
    }>('fileoffer-01.json');
    const offer: FileOffer = {
      transferId: hexBytes(v.transfer_id_hex),
      name: v.name,
      size: v.size,
      mime: v.mime,
      manifestDigest: hexBytes(v.manifest_digest_hex),
      chunkCount: v.chunk_count,
      compress: v.compress,
      mode: v.mode,
      keepSeed: v.keep_seed,
      ttlMs: v.ttl_ms,
      originId: hexBytes(v.origin_id_hex),
      contentId: hexBytes(v.content_id_hex),
    };
    expect(hex(encodeFileOffer(offer))).toBe(v.body_hex);
    const decoded = decodeFileOffer(hexBytes(v.body_hex));
    expect(decoded.originId).toEqual(offer.originId);
    expect(decoded.contentId).toEqual(offer.contentId);
    expect(hex(encodeFileOffer(decoded))).toBe(v.body_hex);
  });

  it('decodes a Go-generated v2 FileOffer with file_key, chunks and manifest', () => {
    const v = load<{ offer_hex: string; manifest_hex: string }>('fileoffer-v2-01.json');
    const offer = decodeFileOffer(hexBytes(v.offer_hex));
    expect(offer.fileKey).toHaveLength(32);
    expect(offer.contentId).toHaveLength(32);
    expect(offer.chunks).toHaveLength(1);
    expect(offer.manifest).toBeTruthy();
    expect(hex(encodeFileOffer(offer))).toBe(v.offer_hex);
    expect(hex(offer.manifest!)).toBe(v.manifest_hex);
  });
});
