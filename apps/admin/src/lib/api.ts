import type {
  ApiErrorBody,
  AuditResponse,
  DevicesResponse,
  LoginResponse,
  MeResponse,
  QueueDetail,
  QueueResponse,
  StatusResponse,
} from "@necto/web-shared";
import { clearSession, readSession, writeSession } from "./session";
import type { SettingsResponse } from "./types";

const configuredBase = import.meta.env.VITE_API_BASE?.trim() ?? "";
export const API_BASE = configuredBase.replace(/\/+$/, "");

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs?: number;

  constructor(status: number, code: string, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

interface RequestOptions {
  method?: "GET" | "POST";
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
}

const localizedErrors: Record<string, string> = {
  unauthorized: "登录已过期，请重新登录。",
  invalid_credentials: "用户名或密码错误。",
  too_many_attempts: "尝试次数过多，请稍后再试。",
  invalid_request: "请求参数不正确。",
  not_found: "请求的数据不存在。",
  method_not_allowed: "请求方式不受支持。",
  not_implemented: "该功能暂未开放。",
  origin_not_allowed: "当前来源不允许访问管理台。",
  internal_error: "服务器处理请求时出错，请稍后重试。",
  http_error: "服务器处理请求失败，请稍后重试。",
};

async function readError(response: Response): Promise<ApiErrorBody> {
  try {
    const value: unknown = await response.json();
    if (
      typeof value === "object" &&
      value !== null &&
      "error" in value &&
      typeof value.error === "object" &&
      value.error !== null
    ) {
      const error = value.error as Partial<ApiErrorBody>;
      if (typeof error.code === "string" && typeof error.message === "string") {
        return {
          code: error.code,
          message: localizedErrors[error.code] ?? "请求失败，请稍后重试。",
          retry_after_ms:
            typeof error.retry_after_ms === "number" ? error.retry_after_ms : undefined,
        };
      }
    }
  } catch {
    // Fall through to a generic message when the proxy returned HTML.
  }
  return { code: "http_error", message: localizedErrors.http_error };
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers({ Accept: "application/json" });
  const { method = "GET", body, auth = true, signal } = options;
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (auth) {
    const session = readSession();
    if (session) headers.set("Authorization", `Bearer ${session.token}`);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      credentials: "omit",
      cache: "no-store",
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "network_error", "无法连接到服务器，请检查服务和网络。");
  }

  if (!response.ok) {
    const info = await readError(response);
    if (response.status === 401 && auth) clearSession();
    throw new ApiError(response.status, info.code, info.message, info.retry_after_ms);
  }

  const refreshedExpiry = Number(response.headers.get("X-Session-Expires-At"));
  if (auth && Number.isFinite(refreshedExpiry) && refreshedExpiry > 0) {
    const session = readSession();
    if (session) writeSession({ ...session, expiresAtMs: refreshedExpiry });
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function login(username: string, password: string): Promise<LoginResponse> {
  const result = await request<LoginResponse>("/api/auth/login", {
    method: "POST",
    body: { username, password },
    auth: false,
  });
  writeSession({ token: result.token, username: result.username, expiresAtMs: result.expires_at_ms });
  return result;
}

export function fetchMe(signal?: AbortSignal): Promise<MeResponse> {
  return request<MeResponse>("/api/auth/me", { signal });
}

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
}

export function fetchStatus(signal?: AbortSignal): Promise<StatusResponse> {
  return request<StatusResponse>("/api/status", { signal });
}

export function fetchDevices(signal?: AbortSignal): Promise<DevicesResponse> {
  return request<DevicesResponse>("/api/devices", { signal });
}

export function fetchQueue(
  options: { limit?: number; beforeId?: number } = {},
  signal?: AbortSignal,
): Promise<QueueResponse> {
  const params = new URLSearchParams();
  if (options.limit) params.set("limit", String(options.limit));
  if (options.beforeId) params.set("before_id", String(options.beforeId));
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return request<QueueResponse>(`/api/queue${suffix}`, { signal });
}

export function fetchQueueDetail(envelopeId: number, signal?: AbortSignal): Promise<QueueDetail> {
  return request<QueueDetail>(`/api/queue/${envelopeId}`, { signal });
}

export function fetchAudit(
  options: { limit?: number; beforeId?: number; action?: string } = {},
  signal?: AbortSignal,
): Promise<AuditResponse> {
  const params = new URLSearchParams();
  if (options.limit) params.set("limit", String(options.limit));
  if (options.beforeId) params.set("before_id", String(options.beforeId));
  if (options.action) params.set("action", options.action);
  const suffix = params.size > 0 ? `?${params.toString()}` : "";
  return request<AuditResponse>(`/api/audit${suffix}`, { signal });
}

export function fetchSettings(signal?: AbortSignal): Promise<SettingsResponse> {
  return request<SettingsResponse>("/api/settings", { signal });
}

export function updateSettings(settings: SettingsResponse): Promise<SettingsResponse> {
  return request<SettingsResponse>("/api/settings", { method: "POST", body: settings });
}

/** Base URL for a future necto/1 WebSocket connection, using the same host as the API. */
export function websocketURL(): string {
  if (API_BASE) {
    const url = new URL(API_BASE, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/ws/v1";
    url.search = "";
    url.hash = "";
    return url.toString();
  }
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}/ws/v1`;
}
