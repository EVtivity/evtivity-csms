// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Browser-safe: imported by the CSMS and the portal through `@evtivity/lib/session-request`.

/** The API's code for a write whose CSRF header is not the token of its cookie. */
const CSRF_INVALID = 'CSRF_INVALID';

export interface SessionRequest {
  /** Changes data: the API checks the CSRF token. */
  write: boolean;
  /** The token in the CSRF cookie now, null without one. */
  csrfToken: () => string | null;
  /** Sends the request with this token; every try gets its own headers. */
  send: (csrfToken: string | null) => Promise<Response>;
  /** Renews the session: false when it is over; throws when that is not known. */
  renew: () => Promise<boolean>;
}

async function isCsrfRefusal(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  try {
    const body = (await res.clone().json()) as { code?: unknown } | null;
    return body?.code === CSRF_INVALID;
  } catch {
    // fail-open: an answer that cannot be read is given to the caller as it is.
    return false;
  }
}

/**
 * How long no renewal is sent after one that got no answer about the session (503, no
 * connection). It doubles with each one in a row, so the pages of a server that comes back do
 * not all ask it at once.
 */
const RENEWAL_PAUSE_MS = 2_000;
const LONGEST_RENEWAL_PAUSE_MS = 30_000;
/** The same after a 429 without a readable `Retry-After`, and the longest it may ask for. */
const LIMITED_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 60_000;

/**
 * Renews the session, one renewal at a time for every request that waits for it. Only 401 and
 * 403 say that the session is over (false). Any other failure (429, 503, no answer) says
 * nothing about it: it is thrown as the error of the request that needed the renewal, and the
 * next request after a short pause tries again. In the pause a request gets the same error;
 * only the sign-out skips it (`skipPause`), since a session it cannot end stays open.
 */
export function createSessionRenewal(
  post: () => Promise<Response>,
  errorOf: (status: number, body: unknown) => Error,
): (options?: { skipPause?: boolean }) => Promise<boolean> {
  let running: Promise<boolean> | null = null;
  let paused: { until: number; error: unknown } | null = null;
  let unanswered = 0;
  const pause = (ms: number, error: unknown): never => {
    paused = { until: Date.now() + ms, error };
    throw error;
  };
  const longerPause = (error: unknown): never =>
    pause(Math.min(RENEWAL_PAUSE_MS * 2 ** unanswered++, LONGEST_RENEWAL_PAUSE_MS), error);
  const renew = async (skipPause: boolean): Promise<boolean> => {
    if (!skipPause && paused != null && Date.now() < paused.until) throw paused.error;
    paused = null;
    let res: Response;
    try {
      res = await post();
    } catch (err) {
      return longerPause(err);
    }
    if (res.ok || res.status === 401 || res.status === 403) {
      unanswered = 0;
      return res.ok;
    }
    const body: unknown = await (res.json() as Promise<unknown>).catch(() => null);
    const error = errorOf(res.status, body);
    if (res.status !== 429) return longerPause(error);
    const asked = Number(res.headers.get('retry-after')) * 1000;
    return pause(asked > 0 ? Math.min(asked, LONGEST_PAUSE_MS) : LIMITED_PAUSE_MS, error);
  };
  return ({ skipPause = false } = {}) => {
    running ??= renew(skipPause).finally(() => {
      running = null;
    });
    return running;
  };
}

/**
 * Sends a request with the session cookies and repeats it when the session was renewed
 * under it. Every renewal, also of another tab, sets a new CSRF cookie:
 *
 * - The session expired (401; the portal answers an expired CSRF cookie with 403
 *   CSRF_INVALID): renews it once and repeats with the new token.
 * - The token was refused and the cookie holds another one now: repeats once with that one.
 *
 * The protection stays as strong: the API still compares each header with the cookie, only
 * a script of the page's own site reads that cookie, and the API refuses before it does
 * anything, so no write runs twice.
 */
export async function sendWithSession(
  request: SessionRequest,
): Promise<{ res: Response; sessionLost: boolean }> {
  let renewed = false;
  let repeated = false;
  for (;;) {
    const sent = request.csrfToken();
    const res = await request.send(sent);
    const refused = request.write && (await isCsrfRefusal(res));
    const token = request.csrfToken();
    if (refused && !repeated && token != null && token !== sent) {
      repeated = true;
      continue;
    }
    const expired = res.status === 401 || (refused && token == null && !renewed);
    if (!expired) return { res, sessionLost: false };
    if (renewed || !(await request.renew())) return { res, sessionLost: true };
    renewed = true;
  }
}
