import { beforeEach, describe, expect, it } from "vitest";
import {
  SESSION_STORAGE_KEY,
  clearSession,
  readSession,
  writeSession,
} from "./session";

describe("admin session storage", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("round-trips a session through sessionStorage only", () => {
    const session = {
      token: "a".repeat(43),
      username: "admin",
      expiresAtMs: 2_000,
    };
    writeSession(session);
    expect(readSession(1_000)).toEqual(session);
    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).not.toBeNull();
    expect(localStorage.length).toBe(0);
    clearSession();
    expect(readSession(1_000)).toBeNull();
  });

  it("removes an expired session", () => {
    writeSession({ token: "a".repeat(43), username: "admin", expiresAtMs: 2_000 });
    expect(readSession(2_000)).toBeNull();
    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("discards malformed persisted data", () => {
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token: "short" }));
    expect(readSession()).toBeNull();
    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });
});
