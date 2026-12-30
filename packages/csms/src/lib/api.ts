// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { apiFieldErrors } from '@evtivity/lib/api-field-errors';
import { hasPermission } from '@evtivity/lib/permissions';
import { PAGE_ACCOUNT_HEADER, SESSION_ACCOUNT_CHANGED } from '@evtivity/lib/page-account';
import { createSessionRenewal, sendWithSession } from '@evtivity/lib/session-request';
import { API_BASE_URL } from './config';
import { ACCOUNT_RESOURCE, accountAction } from './account-actions';
import { pageAccount } from './page-account';
import { actionLogPermissions } from './action-log-permissions';
import { loginPathFor } from './return-to';
import { numberRefused, UNREADABLE_NUMBER } from './typed-decimal';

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

// The fields the API refused with its reason (`apiFieldErrors`). A form shows
// them through `useFormErrors`, never merged into its own checks before a
// submit: an old refusal would then block every new one.
export function getApiErrorFieldDetails(err: unknown): Record<string, string> {
  return err instanceof ApiError ? apiFieldErrors(err.body) : {};
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** One renewal at a time: concurrent 401s wait for the same call. */
const renewSession = createSessionRenewal(
  () => fetch(`${BASE_URL}/v1/auth/refresh`, { method: 'POST', credentials: 'include' }),
  (status, body) => new ApiError(status, body),
);

// Sign-in steps run without a session: their 401 is the answer (wrong credentials, an
// expired MFA token), not an expired session to renew, and a repeat would count as a second
// wrong password or code toward the lockout.
function isSignInStep(path: string): boolean {
  return (
    path.endsWith('/auth/login') ||
    path.endsWith('/auth/refresh') ||
    path.endsWith('/auth/force-change-password') ||
    path.endsWith('/auth/mfa/verify') ||
    path.endsWith('/auth/mfa/resend') ||
    path.startsWith('/v1/auth/passkey/') ||
    path.startsWith('/v1/auth/webauthn/')
  );
}

/** Another person signed in on this browser: this page shows the wrong account. */
function isAccountChanged(body: unknown): boolean {
  return (body as { code?: unknown } | null)?.code === SESSION_ACCOUNT_CHANGED;
}

/**
 * The headers every write with the session cookie carries: the CSRF token and the account
 * this page was loaded for. The only place that sets them (page-write-headers-guard.test.ts).
 */
function writeHeaders(csrf: string | null, account: string | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (csrf != null) headers['X-CSRF-Token'] = csrf;
  if (account != null) headers[PAGE_ACCOUNT_HEADER] = account;
  return headers;
}

/** The error of a refused write; a page of another account loads again. */
export async function refusedWrite(res: Response): Promise<ApiError> {
  const body: unknown = await (res.json() as Promise<unknown>).catch(() => null);
  if (isAccountChanged(body)) pageAccount.reload();
  return new ApiError(res.status, body);
}

/**
 * A write with a JSON body. A number field whose text is not a clear number never leaves the
 * page: JSON would turn NaN into null, which clears a stored amount without a word.
 */
async function send<T>(method: string, path: string, body: unknown): Promise<T> {
  const json = JSON.stringify(body, (_key, value: unknown) => {
    if (value === UNREADABLE_NUMBER || (typeof value === 'number' && !Number.isFinite(value))) {
      numberRefused();
      throw new ApiError(400, { code: 'NUMBER_NOT_CLEAR' });
    }
    return value;
  });
  return request<T>(path, { method, body: json });
}

/** A write the browser could not send, because it has no network: nothing was saved. */
export const OFFLINE = 'OFFLINE';

async function sendRequest(path: string, init: RequestInit, isWrite: boolean): Promise<Response> {
  // Read before the request: a connection lost later says nothing about what was saved.
  const offline = isWrite && !navigator.onLine;
  try {
    return await fetch(`${BASE_URL}${path}`, init);
  } catch (err) {
    if (offline) throw new ApiError(0, { code: OFFLINE });
    throw err;
  }
}

function fetchInSession(
  path: string,
  init: SessionInit,
): Promise<{ res: Response; sessionLost: boolean }> {
  const write = MUTATING_METHODS.has(init.method ?? 'GET');
  const account = pageAccount.id();
  return sendWithSession({
    write,
    csrfToken: getCsrfToken,
    // A sign-out that does not reach the server leaves the session open.
    renew: () => renewSession({ skipPause: path.endsWith('/auth/logout') }),
    send: (csrf) =>
      sendRequest(
        path,
        {
          ...init,
          headers: { ...init.headers, ...(write ? writeHeaders(csrf, account) : {}) },
          credentials: 'include',
        },
        write,
      ),
  });
}

type SessionInit = Omit<RequestInit, 'headers'> & { headers?: Record<string, string> };

/** A sign-in step: its answer is final, there is no session to renew. */
function signInStepFetch(path: string, init: SessionInit): Promise<Response> {
  const write = MUTATING_METHODS.has(init.method ?? 'GET');
  const headers = {
    ...init.headers,
    ...(write ? writeHeaders(getCsrfToken(), pageAccount.id()) : {}),
  };
  return sendRequest(path, { ...init, headers, credentials: 'include' }, write);
}

/**
 * A request with the session cookie, for the callers that read the reply themselves (a file,
 * a stream). Renews an expired session and repeats, each time with the CSRF token of now
 * (`sendWithSession`) and always with the account the first try had: a repeat after somebody
 * else signed in stays refused. When the session is over, the page goes to the sign-in.
 */
export async function sessionFetch(path: string, init: SessionInit): Promise<Response> {
  const { res, sessionLost } = await fetchInSession(path, init);
  if (!sessionLost) return res;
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const options = {
    ...init,
    headers: {
      ...(init?.body != null ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers as Record<string, string> | undefined),
    },
  };
  const res = isSignInStep(path)
    ? await signInStepFetch(path, options)
    : await sessionFetch(path, options);

  if (!res.ok) throw await refusedWrite(res);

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
  const account = accountAction(method, pathOnly);
  if (account != null) return `${ACCOUNT_RESOURCE}.${account}`;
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
  // POST /v1/access-logs needs logs:write: without it the post is only a 403.
  // The API access log still records every call.
  if (!hasPermission([...actionLogPermissions()], 'logs:write')) return;
  const action = deriveAction(method, path);
  if (action == null) return;
  const metadata: Record<string, unknown> = { path };
  const sanitized = sanitizeBody(body);
  if (sanitized != null) {
    metadata['body'] = sanitized;
  }
  // Not request(): access logging is fire-and-forget and never leads to the sign-in page.
  fetchInSession('/v1/access-logs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, metadata }),
  }).catch(() => {});
}

export const api = {
  get<T>(path: string): Promise<T> {
    return request<T>(path);
  },
  post<T>(path: string, body: unknown): Promise<T> {
    const result = send<T>('POST', path, body);
    result
      .then(() => {
        logAction('POST', path, body);
      })
      .catch(() => {});
    return result;
  },
  patch<T>(path: string, body: unknown): Promise<T> {
    const result = send<T>('PATCH', path, body);
    result
      .then(() => {
        logAction('PATCH', path, body);
      })
      .catch(() => {});
    return result;
  },
  put<T>(path: string, body: unknown): Promise<T> {
    const result = send<T>('PUT', path, body);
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
  const res = await sessionFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw await refusedWrite(res);
  if (res.body == null) throw new ApiError(res.status, null);
  return res.body;
}
