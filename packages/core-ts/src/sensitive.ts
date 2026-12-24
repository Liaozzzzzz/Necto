/**
 * Port of core/clipboard/sensitive.go: heuristic rules from security.md §7.1
 * that flag clipboard text which should not be auto-applied on receivers.
 * The reason never includes the content itself.
 */
export const SensitiveRule = {
  PrivateKey: "private_key",
  TokenPrefix: "token_prefix",
  Bearer: "bearer",
  PasswordField: "password_field",
  HighEntropy: "high_entropy",
} as const;

export interface SensitiveDetection {
  sensitive: boolean;
  rule?: string;
}

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const PASSWORD_PATTERN = /password\s*[:=]\s*\S+/i;
const TOKEN_PREFIXES = ["ghp_", "AKIA", "sk-", "xoxb-", "eyJhbGciOi"];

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
  if (text.length === 0) return {sensitive: false};
  if (PRIVATE_KEY_PATTERN.test(text)) return {sensitive: true, rule: SensitiveRule.PrivateKey};
  for (const prefix of TOKEN_PREFIXES) {
    if (text.includes(prefix)) return {sensitive: true, rule: SensitiveRule.TokenPrefix};
  }
  if (/\bBearer\s+[A-Za-z0-9\-._~+/=]{8,}/.test(text)) return {sensitive: true, rule: SensitiveRule.Bearer};
  if (PASSWORD_PATTERN.test(text)) return {sensitive: true, rule: SensitiveRule.PasswordField};
  const length = [...text].length;
  if (length >= HIGH_ENTROPY_MIN_RUNES && length <= HIGH_ENTROPY_MAX_RUNES &&
      shannonEntropy(text) >= HIGH_ENTROPY_THRESHOLD) {
    return {sensitive: true, rule: SensitiveRule.HighEntropy};
  }
  return {sensitive: false};
}
