// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hasPermission } from '@evtivity/lib/permissions';
import { API_BASE_URL } from './config';
import { actionLogPermissions } from './action-log-permissions';
import { loginPathFor } from './return-to';

const BASE_URL = API_BASE_URL;

function getCsrfToken(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)csms_csrf=([^;]*)/);
  return match?.[1] ?? null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
  ) {
    super(`API error ${String(status)}`);
    this.name = 'ApiError';
  }

  get isServerDown(): boolean {
    return (
      this.status === 0 ||
      this.status === 500 ||
      this.status === 502 ||
      this.status === 503 ||
      this.status === 504
    );
  }
}

// Safely extract `code` from an ApiError body. Returns null when the error is
// not an ApiError or the body shape doesn't carry a string code field. Use this
// to drive UI error mapping (e.g. PROFILE_ID_IN_USE -> friendly message).
export function getApiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body;
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return null;
  const code = (body as Record<string, unknown>).code;
  return typeof code === 'string' ? code : null;
}

// Safely extract `details` (field -> message map) from an ApiError body. The
// global error handler attaches this on VALIDATION_ERROR responses so forms
// can show server-rejected fields next to the offending input. Returns an
// empty object when the error doesn't carry field details — callers can safely
// spread it without first checking for null.
export function getApiErrorFieldDetails(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError)) return {};
  const body = err.body;
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return {};
  const details = (body as Record<string, unknown>).details;
  if (details == null || typeof details !== 'object' || Array.isArray(details)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(details as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

let refreshPromise: Promise<boolean> | null = null;

async function attemptRefresh(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE_URL}/v1/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    });
    return res.ok;
  } catch (err) {
    console.warn('Refresh the session failed', err);
    return false;
  }
}

// One refresh at a time: concurrent 401s wait for the same refresh call.
function refreshOnce(): Promise<boolean> {
  if (refreshPromise == null) {
    refreshPromise = attemptRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

// Sign-in steps run without a session: their 401 is the answer (wrong credentials, an
// expired MFA token), not an expired session to renew.
function isSignInStep(path: string): boolean {
  return (
    path.endsWith('/auth/login') ||
    path.endsWith('/auth/refresh') ||
    path.startsWith('/v1/auth/passkey/') ||
    path.startsWith('/v1/auth/webauthn/')
  );
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...(init?.body != null ? { 'Content-Type': 'application/json' } : {}),
    ...(init?.headers as Record<string, string> | undefined),
  };

  const method = init?.method ?? 'GET';
  if (MUTATING_METHODS.has(method)) {
    const csrf = getCsrfToken();
    if (csrf != null) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && !isSignInStep(path)) {
    const refreshed = await refreshOnce();

    if (refreshed) {
      const retryRes = await fetch(`${BASE_URL}${path}`, {
        ...init,
        headers,
        credentials: 'include',
      });
      if (retryRes.ok) {
        if (retryRes.status === 204) return undefined as T;
        return retryRes.json() as Promise<T>;
      }
      // The session was renewed and the retry got its own answer (a refused proof, a
      // validation error): report that answer, not a lost session.
      if (retryRes.status !== 401) {
        const retryBody: unknown = await (retryRes.json() as Promise<unknown>).catch(() => null);
        throw new ApiError(retryRes.status, retryBody);
      }
    }

    // Do not redirect to /login for the hydration call (/users/me).
    // The auth store catch handler sets isAuthenticated=false, and
    // ProtectedRoute handles the redirect. A hard redirect here would
    // cause an infinite loop: mount -> hydrate -> 401 -> redirect -> mount.
    if (!path.endsWith('/users/me')) {
      const { pathname, search, hash } = window.location;
      window.location.href = loginPathFor(`${pathname}${search}${hash}`);
    }
    throw new ApiError(401, null);
  }

  if (!res.ok) {
    const body: unknown = await (res.json() as Promise<unknown>).catch(() => null);
    throw new ApiError(res.status, body);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json() as Promise<T>;
}

const METHOD_VERBS: Record<string, string> = {
  POST: 'create',
  PATCH: 'update',
  PUT: 'update',
  DELETE: 'delete',
};

const SKIP_ACTION_LOG = new Set(['/v1/access-logs', '/v1/access-logs/me', '/v1/auth/login']);

function deriveAction(method: string, path: string): string | null {
  if (SKIP_ACTION_LOG.has(path)) return null;
  const verb = METHOD_VERBS[method];
  if (verb == null) return null;
  const pathOnly = path.split('?')[0] ?? path;
  const segments = pathOnly.replace(/^\/v1\//, '').split('/');
  const resource = segments[0];
  if (resource == null || resource === '') return null;
  const singular = resource.replace(/-/g, '_').replace(/s$/, '');
  return `${singular}.${verb}`;
}

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordHash',
  'currentPassword',
  'newPassword',
  'token',
  'secret',
  'authToken',
  'basicAuthPasswordHash',
]);

function sanitizeBody(body: unknown): Record<string, unknown> | undefined {
  if (body == null || typeof body !== 'object') return undefined;
  const obj = body as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.has(key)) {
      clean[key] = '***';
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

function logAction(method: string, path: string, body?: unknown): void {
  // POST /v1/access-logs needs logs:write: without it the post is only a 403
  // (security review AUTH-3). The API access log still records every call.
  if (!hasPermission([...actionLogPermissions()], 'logs:write')) return;
  const action = deriveAction(method, path);
  if (action == null) return;
  const metadata: Record<string, unknown> = { path };
  const sanitized = sanitizeBody(body);
  if (sanitized != null) {
    metadata['body'] = sanitized;
  }
  // Use raw fetch instead of request() to avoid 401 redirect logic.
  // Access logging is fire-and-forget and should never trigger navigation.
  const logHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  const csrf = getCsrfToken();
  if (csrf != null) {
    logHeaders['X-CSRF-Token'] = csrf;
  }
  fetch(`${BASE_URL}/v1/access-logs`, {
    method: 'POST',
    headers: logHeaders,
    body: JSON.stringify({ action, metadata }),
    credentials: 'include',
  }).catch(() => {});
}

export const api = {
  get<T>(path: string): Promise<T> {
    return request<T>(path);
  },
  post<T>(path: string, body: unknown): Promise<T> {
    const result = request<T>(path, { method: 'POST', body: JSON.stringify(body) });
    result
      .then(() => {
        logAction('POST', path, body);
      })
      .catch(() => {});
    return result;
  },
  patch<T>(path: string, body: unknown): Promise<T> {
    const result = request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
    result
      .then(() => {
        logAction('PATCH', path, body);
      })
      .catch(() => {});
    return result;
  },
  put<T>(path: string, body: unknown): Promise<T> {
    const result = request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
    result
      .then(() => {
        logAction('PUT', path, body);
      })
      .catch(() => {});
    return result;
  },
  delete<T>(path: string, body?: unknown): Promise<T> {
    const result = request<T>(path, {
      method: 'DELETE',
      ...(body != null ? { body: JSON.stringify(body) } : {}),
    });
    result
      .then(() => {
        logAction('DELETE', path, body);
      })
      .catch(() => {});
    return result;
  },
};

/**
 * POSTs JSON to an endpoint that answers text/event-stream and returns the
 * response body for `readAiStream`. Same cookie, CSRF and refresh handling as
 * `api.post`. Errors before the stream opens are JSON and throw `ApiError`.
 * Aborting `signal` cancels the request and the stream.
 */
export async function postStream(
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  const csrf = getCsrfToken();
  if (csrf != null) headers['X-CSRF-Token'] = csrf;
  const init: RequestInit = {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    credentials: 'include',
    signal,
  };
  let res = await fetch(`${BASE_URL}${path}`, init);
  if (res.status === 401 && (await refreshOnce())) {
    res = await fetch(`${BASE_URL}${path}`, init);
  }
  if (!res.ok) {
    const errorBody: unknown = await (res.json() as Promise<unknown>).catch(() => null);
    throw new ApiError(res.status, errorBody);
  }
  if (res.body == null) throw new ApiError(res.status, null);
  return res.body;
}
