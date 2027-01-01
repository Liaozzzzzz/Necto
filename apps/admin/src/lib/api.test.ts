import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fetchStatus, login, request } from '@/lib/api';
import { SESSION_STORAGE_KEY, readSession, writeSession } from '@/lib/session';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('admin API client', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('logs in without cookies and stores the returned token in sessionStorage', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        token: 't'.repeat(43),
        username: 'admin',
        expires_at_ms: 2_000_000,
      }),
    );
    const result = await login('admin', 'testing password 123');
    expect(result.username).toBe('admin');
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/auth/login');
    expect(options?.credentials).toBe('omit');
    expect(new Headers(options?.headers).get('Authorization')).toBeNull();
    expect(String(options?.body)).not.toContain('cookie');
    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).toContain('t'.repeat(43));
    expect(localStorage.length).toBe(0);
  });

  it('adds a Bearer header and refreshes the sliding expiry from a response', async () => {
    const refreshedExpiry = Date.now() + 60_000;
    writeSession({ token: 'b'.repeat(43), username: 'admin', expiresAtMs: Date.now() + 10_000 });
    fetchMock.mockImplementationOnce(async () =>
      jsonResponse({}, 200, { 'X-Session-Expires-At': String(refreshedExpiry) }),
    );
    await request('/api/status');
    const [, options] = fetchMock.mock.calls[0];
    expect(new Headers(options?.headers).get('Authorization')).toBe(`Bearer ${'b'.repeat(43)}`);
    expect(readSession()?.expiresAtMs).toBe(refreshedExpiry);
  });

  it('clears the local session when the server rejects it', async () => {
    writeSession({ token: 'c'.repeat(43), username: 'admin', expiresAtMs: 9_999_999 });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: { code: 'unauthorized', message: 'The session is missing, expired, or revoked.' },
        },
        401,
      ),
    );
    await expect(fetchStatus()).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('parses rate limiting details and network failures', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error: { code: 'too_many_attempts', message: 'Too many login attempts.', retry_after_ms: 30_000 },
        },
        429,
      ),
    );
    await expect(login('admin', 'testing password 123')).rejects.toMatchObject({
      status: 429,
      code: 'too_many_attempts',
      retryAfterMs: 30_000,
    });

    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    const error = await fetchStatus().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('network_error');
  });
});
