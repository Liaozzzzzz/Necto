export const SESSION_STORAGE_KEY = "necto.admin.session.v1";

export interface AdminSession {
  token: string;
  username: string;
  expiresAtMs: number;
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * The admin token lives in sessionStorage only: same-tab refresh survives,
 * closing the tab clears it, and it is never written to localStorage.
 */
export function readSession(now = Date.now()): AdminSession | null {
  const store = storage();
  if (!store) return null;
  const raw = store.getItem(SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value !== "object" ||
      value === null ||
      !("token" in value) ||
      !("username" in value) ||
      !("expiresAtMs" in value) ||
      typeof value.token !== "string" ||
      typeof value.username !== "string" ||
      typeof value.expiresAtMs !== "number" ||
      value.token.length < 20 ||
      value.username.length === 0 ||
      !Number.isFinite(value.expiresAtMs)
    ) {
      store.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    if (value.expiresAtMs <= now) {
      store.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return {
      token: value.token,
      username: value.username,
      expiresAtMs: value.expiresAtMs,
    };
  } catch {
    store.removeItem(SESSION_STORAGE_KEY);
    return null;
  }
}

export function writeSession(session: AdminSession): void {
  const store = storage();
  if (!store) return;
  store.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  const store = storage();
  if (!store) return;
  store.removeItem(SESSION_STORAGE_KEY);
}
