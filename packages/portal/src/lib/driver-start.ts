// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { api, ApiError, getApiErrorCode } from '@/lib/api';
import { pause } from '@/lib/pause';

/** `GET /v1/portal/chargers/sessions/active`: the driver's running and starting sessions. */
export interface ActiveSessions {
  data: { id: string; stationId: string }[];
}

export function fetchActiveSessions(): Promise<ActiveSessions> {
  return api.get<ActiveSessions>('/v1/portal/chargers/sessions/active');
}

/** The reply to the start is lost and no session runs at the charger. */
export class DriverStartUnknownError extends Error {
  constructor() {
    super('The start of the charging session is not confirmed');
    this.name = 'DriverStartUnknownError';
  }
}

/** The server answered this start. Anything else (no reply, a proxy's error) leaves it open. */
function isAnswer(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.status >= 400 && err.status < 500) return true;
  const code = getApiErrorCode(err);
  return code != null && code !== 'INTERNAL_ERROR';
}

/** The connection stayed away: the server could not be asked what became of the start. */
export class DriverStartUncheckedError extends Error {
  constructor() {
    super('The sessions of the driver could not be read');
    this.name = 'DriverStartUncheckedError';
  }
}

/** How often the server is asked before a start without a session counts as not begun. */
const QUESTIONS = 2;
/** After so many questions without an answer the page stops waiting and says so. */
const MAX_FAILURES = 6;
/** A question without an answer after this time counts as failed. */
const QUESTION_TIMEOUT_MS = 8000;

function askWithin(ms: number): Promise<ActiveSessions> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('No answer in time'));
    }, ms);
  });
  return Promise.race([fetchActiveSessions(), timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/**
 * The driver's session at the charger after a start whose reply was lost. The server records
 * the session before it holds money, and a second start answers the same session, so the
 * driver may tap again when none is found (`DriverStartUnknownError`) but not while nobody
 * could be asked (`DriverStartUncheckedError`).
 */
export async function findStartedSession(stationId: string, signal: AbortSignal): Promise<string> {
  let answers = 0;
  for (let failures = 0; failures < MAX_FAILURES; ) {
    await pause(signal);
    try {
      const { data } = await askWithin(QUESTION_TIMEOUT_MS);
      const own = data.find((s) => s.stationId === stationId);
      if (own != null) return own.id;
      answers += 1;
      if (answers === QUESTIONS) throw new DriverStartUnknownError();
    } catch (err) {
      if (err instanceof DriverStartUnknownError || isAnswer(err)) throw err;
      console.warn('The sessions of the driver could not be read yet', err);
      failures += 1;
    }
  }
  throw new DriverStartUncheckedError();
}

/** Starts charging as the signed-in driver and answers the id of the session. */
export async function startDriverSession(
  stationId: string,
  evseId: number,
  body: Record<string, unknown>,
  { onChecking, signal }: { onChecking: () => void; signal: AbortSignal },
): Promise<string> {
  try {
    const started = await api.post<{ chargingSessionId: string }>(
      `/v1/portal/chargers/${stationId}/evse/${String(evseId)}/start`,
      body,
    );
    return started.chargingSessionId;
  } catch (err) {
    if (isAnswer(err)) throw err;
    onChecking();
    return findStartedSession(stationId, signal);
  }
}
