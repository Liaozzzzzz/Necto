import { describe, expect, it } from "vitest";
import { detectSensitiveText, shannonEntropy } from "../src/sensitive";

describe("detectSensitiveText", () => {
  it("matches the Go rules in order", () => {
    expect(detectSensitiveText("")).toEqual({sensitive: false});
    expect(detectSensitiveText("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----"))
      .toEqual({sensitive: true, rule: "private_key"});
    expect(detectSensitiveText("token: ghp_abcdefghijklmnopqrstuvwxyz0123456789"))
      .toEqual({sensitive: true, rule: "token_prefix"});
    expect(detectSensitiveText("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"))
      .toEqual({sensitive: true, rule: "token_prefix"});
    expect(detectSensitiveText("Authorization: Bearer abcdef1234567890"))
      .toEqual({sensitive: true, rule: "bearer"});
    expect(detectSensitiveText("password=hunter2 please"))
      .toEqual({sensitive: true, rule: "password_field"});
    expect(detectSensitiveText("db_password: s3cr3t"))
      .toEqual({sensitive: true, rule: "password_field"});
    expect(detectSensitiveText("k7Xp9Qm2Zr5Tt8Wv3Lb6Nc1Hf")).toEqual({sensitive: true, rule: "high_entropy"});
  });

  it("leaves ordinary clipboard text alone", () => {
    expect(detectSensitiveText("hello phone")).toEqual({sensitive: false});
    expect(detectSensitiveText("会议改到下午三点，请带上笔记本电脑。").sensitive).toBe(false);
    // Long prose has low per-character entropy.
    expect(detectSensitiveText("the quick brown fox jumps over the lazy dog again and again").sensitive).toBe(false);
    // "password:" without a value is not a secret.
    expect(detectSensitiveText("password: ").sensitive).toBe(false);
    // Below the entropy rule's minimum length.
    expect(detectSensitiveText("aB3dE7fG9kL").sensitive).toBe(false);
  });

  it("computes Shannon entropy per character", () => {
    expect(shannonEntropy("aaaa")).toBe(0);
    expect(shannonEntropy("ab")).toBeCloseTo(1, 10);
    expect(shannonEntropy("aabb")).toBeCloseTo(1, 10);
  });
});
