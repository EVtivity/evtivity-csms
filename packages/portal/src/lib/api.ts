// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { apiFieldErrors } from '@evtivity/lib/api-field-errors';
import { PAGE_ACCOUNT_HEADER, SESSION_ACCOUNT_CHANGED } from '@evtivity/lib/page-account';
import { createSessionRenewal, sendWithSession } from '@evtivity/lib/session-request';
import { API_BASE_URL } from './config';
import { pageAccount } from './page-account';
import { queryClient } from './query';

const BASE_URL = API_BASE_URL;

export function getCsrfToken(): string | null {
  const match = document.cookie.match(/(?:^|;\s*)portal_csrf=([^;]*)/);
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

// The stable `code` of an ApiError body, or null.
export function getApiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const body = err.body;
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return null;
  const code = (body as Record<string, unknown>).code;
  return typeof code === 'string' ? code : null;
}

// The fields the API refused with its reason (`apiFieldErrors`). A form shows them under the
// field until its value changes and never counts them as a check before a submit.
export function getApiErrorFieldDetails(err: unknown): Record<string, string> {
  return err instanceof ApiError ? apiFieldErrors(err.body) : {};
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const PUBLIC_PATHS = new Set([
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/activate',
  '/join-fleet',
  '/mfa-setup',
  '/payments/return',
  '/payout-onboarding',
  '/payout-onboarding/return',
  '/privacy-policy',
  '/terms-of-service',
]);

function isPublicPage(): boolean {
  const p = window.location.pathname;
  return (
    PUBLIC_PATHS.has(p) ||
    p.startsWith('/charge') ||
    p.startsWith('/legal/') ||
    p.startsWith('/qr/') ||
    // The browser-only paths of the QR and charger pages (mobile app guest checkout).
    p.startsWith('/web/qr/') ||
    p.startsWith('/web/charge/') ||
    p.startsWith('/guest-session') ||
    p.startsWith('/location') ||
    // The emailed verify link; without a token the page needs a session.
    (p === '/verify-email' && new URLSearchParams(window.location.search).has('token'))
  );
}

/** One renewal at a time: concurrent 401s wait for the same call. */
const renewSession = createSessionRenewal(
  () => fetch(`${BASE_URL}/v1/portal/auth/refresh`, { method: 'POST', credentials: 'include' }),
  (status, body) => new ApiError(status, body),
);

// Sign-in steps run without a session: their 401 is the answer (wrong credentials, an
// expired MFA token), not an expired session to renew, and a repeat would count as a second
// wrong password or code toward the lockout.
export function isSignInStep(path: string): boolean {
  return (
    path.endsWith('/auth/login') ||
    path.endsWith('/auth/refresh') ||
    path.endsWith('/auth/mfa/verify') ||
    path.endsWith('/auth/mfa/resend') ||
    path.endsWith('/auth/register') ||
    path.startsWith('/v1/portal/auth/passkey/') ||
    path.startsWith('/v1/portal/auth/webauthn/')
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

/** The reply body; a 204 (sign-out) has none. */
function readBody<T>(res: Response): Promise<T> {
  return res.status === 204 ? Promise.resolve(undefined as T) : (res.json() as Promise<T>);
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

/**
 * A request with the session cookie, for the callers that read the reply themselves (a file,
 * a stream). Renews an expired session and repeats, each time with the CSRF token of now
 * (`sendWithSession`) and always with the account the first try had: a repeat after somebody
 * else signed in stays refused. When the session is over, the page goes to the sign-in.
 */
export async function sessionFetch(path: string, init: SessionInit): Promise<Response> {
  const { res, sessionLost } = await fetchInSession(path, init);
  if (!sessionLost) return res;
  // Refresh failed - redirect to login with reason (unless on public page)
  if (!isPublicPage()) {
    // A first-time visitor had no session that could expire.
    window.location.href = pageAccount.expired() ? '/login?reason=session_expired' : '/login';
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

  if (!res.ok) {
    const error = await refusedWrite(res);
    // A version published during the session: reload the documents, so the
    // acceptance step shows instead of the refused page.
    if (error.status === 403 && getApiErrorCode(error) === 'LEGAL_ACCEPTANCE_REQUIRED') {
      void queryClient.invalidateQueries({ queryKey: ['portal-legal'] });
    }
    throw error;
  }

  return readBody<T>(res);
}

const METHOD_VERBS: Record<string, string> = {
  POST: 'create',
  PATCH: 'update',
  PUT: 'update',
  DELETE: 'delete',
};

const SKIP_ACTION_LOG = new Set(['/v1/portal/access-logs', '/v1/portal/auth/login']);

function deriveAction(method: string, path: string): string | null {
  if (SKIP_ACTION_LOG.has(path)) return null;
  const verb = METHOD_VERBS[method];
  if (verb == null) return null;
  const pathOnly = path.split('?')[0] ?? path;
  const segments = pathOnly.replace(/^\/v1\/portal\//, '').split('/');
  const resource = segments[0];
  if (resource == null || resource === '') return null;
  const singular = resource.replace(/-/g, '_').replace(/s$/, '');
  return `${singular}.${verb}`;
}

const SENSITIVE_KEYS = new Set(['password', 'currentPassword', 'newPassword', 'token', 'secret']);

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
  // The log takes entries of signed-in drivers only.
  if (path.startsWith('/v1/portal/guest/') || pageAccount.id() == null) return;
  const action = deriveAction(method, path);
  if (action == null) return;
  const metadata: Record<string, unknown> = { path };
  const sanitized = sanitizeBody(body);
  if (sanitized != null) {
    metadata['body'] = sanitized;
  }
  request('/v1/portal/access-logs', {
    method: 'POST',
    body: JSON.stringify({ action, metadata }),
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
  put<T>(path: string, body: unknown): Promise<T> {
    const result = request<T>(path, { method: 'PUT', body: JSON.stringify(body) });
    result
      .then(() => {
        logAction('PUT', path, body);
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
