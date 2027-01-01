/**
 * Port of core/clipboard/sensitive.go: the built-in heuristics documented in
 * docs/clipboard.md, which flag clipboard text that must not be auto-applied on
 * receivers. Keep the rules in sync with the Go implementation and
 * tests/vectors/sensitive-01.json. The reason never includes the content itself.
 *
 * Behavior notes:
 *  - `private_key` and `token_prefix` are always-on built-ins.
 *  - the rule id is device-local and never leaves the device.
 *  - an unavailable or failed detector must be reported as sensitive, never
 *    as a miss.
 */
export const SensitiveRule = {
  PrivateKey: 'private_key',
  TokenPrefix: 'token_prefix',
  Bearer: 'bearer',
  PasswordField: 'password_field',
  HighEntropy: 'high_entropy',
} as const;

export interface SensitiveDetection {
  sensitive: boolean;
  rule?: string;
}

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
// Shared whitespace set (Unicode White_Space plus U+FEFF), kept explicit so
// the Go and TypeScript regexps do not drift on non-ASCII whitespace.
const SENSITIVE_WHITESPACE = String.raw`\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF`;
const PASSWORD_PATTERN = new RegExp(
  `password[${SENSITIVE_WHITESPACE}]*[:=][${SENSITIVE_WHITESPACE}]*[^${SENSITIVE_WHITESPACE}]+`,
  'i',
);
const BEARER_PATTERN = new RegExp(`\\bBearer[${SENSITIVE_WHITESPACE}]+[A-Za-z0-9._~+/=-]{8,}`);
// TOKEN_PREFIXES are matched as literal substrings; sk- is deliberately not in
// this list. A bare "sk-" is the tail of common English words followed by a
// hyphen (task-, risk-, desk-, mask-), which flagged ordinary clipboard text as
// sensitive, so sk- requires a key-shaped tail instead — the mirror of
// skTokenPattern in core/clipboard/sensitive.go. Rule order is fixed by design
// doc §4.1 / I6; the tail length is part of that semantics.
const TOKEN_PREFIXES = ['ghp_', 'AKIA', 'xoxb-', 'eyJhbGciOi'];
const SK_TOKEN_PATTERN = /sk-[A-Za-z0-9_-]{16,}/;

const HIGH_ENTROPY_MIN_RUNES = 16;
const HIGH_ENTROPY_MAX_RUNES = 128;
const HIGH_ENTROPY_THRESHOLD = 4.5;

/** Shannon entropy in bits per character. */
export function shannonEntropy(text: string): number {
  const counts = new Map<string, number>();
  let total = 0;
  for (const ch of text) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
    total += 1;
  }
  if (total === 0) return 0;
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Apply the rules in their documented order; the first match wins. */
export function detectSensitiveText(text: string): SensitiveDetection {
  if (text.length === 0) return { sensitive: false };
  if (PRIVATE_KEY_PATTERN.test(text)) return { sensitive: true, rule: SensitiveRule.PrivateKey };
  for (const prefix of TOKEN_PREFIXES) {
    if (text.includes(prefix)) return { sensitive: true, rule: SensitiveRule.TokenPrefix };
  }
  if (SK_TOKEN_PATTERN.test(text)) return { sensitive: true, rule: SensitiveRule.TokenPrefix };
  if (BEARER_PATTERN.test(text)) return { sensitive: true, rule: SensitiveRule.Bearer };
  if (PASSWORD_PATTERN.test(text)) return { sensitive: true, rule: SensitiveRule.PasswordField };
  const length = [...text].length;
  if (
    length >= HIGH_ENTROPY_MIN_RUNES &&
    length <= HIGH_ENTROPY_MAX_RUNES &&
    shannonEntropy(text) >= HIGH_ENTROPY_THRESHOLD
  ) {
    return { sensitive: true, rule: SensitiveRule.HighEntropy };
  }
  return { sensitive: false };
}
