import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { detectSensitiveText, shannonEntropy } from '../src/sensitive';

interface SharedTextCase {
  name: string;
  text: string;
  sensitive: boolean;
  rule?: string;
}

const sharedVectors = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../tests/vectors/sensitive-01.json', import.meta.url)), 'utf8'),
) as { text_cases: SharedTextCase[] };

describe('detectSensitiveText', () => {
  it('matches the Go rules in order', () => {
    expect(detectSensitiveText('')).toEqual({ sensitive: false });
    expect(detectSensitiveText('-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----')).toEqual({
      sensitive: true,
      rule: 'private_key',
    });
    expect(detectSensitiveText('token: ghp_abcdefghijklmnopqrstuvwxyz0123456789')).toEqual({
      sensitive: true,
      rule: 'token_prefix',
    });
    expect(detectSensitiveText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig')).toEqual({
      sensitive: true,
      rule: 'token_prefix',
    });
    expect(detectSensitiveText('Authorization: Bearer abcdef1234567890')).toEqual({ sensitive: true, rule: 'bearer' });
    expect(detectSensitiveText('password=hunter2 please')).toEqual({ sensitive: true, rule: 'password_field' });
    expect(detectSensitiveText('db_password: s3cr3t')).toEqual({ sensitive: true, rule: 'password_field' });
    expect(detectSensitiveText('k7Xp9Qm2Zr5Tt8Wv3Lb6Nc1Hf')).toEqual({ sensitive: true, rule: 'high_entropy' });
  });

  it('leaves ordinary clipboard text alone', () => {
    expect(detectSensitiveText('hello phone')).toEqual({ sensitive: false });
    expect(detectSensitiveText('会议改到下午三点，请带上笔记本电脑。').sensitive).toBe(false);
    // Long prose has low per-character entropy.
    expect(detectSensitiveText('the quick brown fox jumps over the lazy dog again and again').sensitive).toBe(false);
    // "password:" without a value is not a secret.
    expect(detectSensitiveText('password: ').sensitive).toBe(false);
    // Below the entropy rule's minimum length.
    expect(detectSensitiveText('aB3dE7fG9kL').sensitive).toBe(false);
  });

  it('computes Shannon entropy per character', () => {
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('ab')).toBeCloseTo(1, 10);
    expect(shannonEntropy('aabb')).toBeCloseTo(1, 10);
  });

  it.each(sharedVectors.text_cases)('matches the shared vector: $name', (tc) => {
    const got = detectSensitiveText(tc.text);
    expect(got.sensitive).toBe(tc.sensitive);
    expect(got.rule).toBe(tc.sensitive ? tc.rule : undefined);
  });
});
