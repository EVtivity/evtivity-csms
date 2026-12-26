// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { api, ApiError, getApiErrorCode } from '@/lib/api';
import { pause } from '@/lib/pause';
import { submitGuestPaymentDetails, type GuestStartResponse } from '@/payments/api';

/**
 * The start key:
 * 32 random bytes made before the start is sent and kept on this device. With it the
 * page asks the server what became of a start whose reply was lost, also after the
 * page was closed or the code was scanned again. It opens the guest's session, so it
 * goes into request bodies only.
 */
const START_KEY_PREFIX = 'evtivity.guestStart';

// Fallback when localStorage is unavailable: the key then lives as long as the page.
const memoryKeys = new Map<string, string>();

function startKeyName(stationId: string, evseId: string | number): string {
  return `${START_KEY_PREFIX}:${stationId}:${String(evseId)}`;
}

function newStartKey(stationId: string, evseId: string | number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const name = startKeyName(stationId, evseId);
  try {
    localStorage.setItem(name, key);
  } catch (err) {
    console.warn('Local storage unavailable, keeping the start key in memory', err);
    memoryKeys.set(name, key);
  }
  return key;
}

/** The key of the last start sent from this device at this EVSE, if any. */
export function readStartKey(stationId: string, evseId: string | number): string | null {
  const name = startKeyName(stationId, evseId);
  try {
    return localStorage.getItem(name) ?? memoryKeys.get(name) ?? null;
  } catch (err) {
    console.warn('Local storage unavailable, reading the start key from memory', err);
    return memoryKeys.get(name) ?? null;
  }
}

function dropStartKey(stationId: string, evseId: string | number): void {
  const name = startKeyName(stationId, evseId);
  memoryKeys.delete(name);
  try {
    localStorage.removeItem(name);
  } catch (err) {
    console.warn('Local storage unavailable, the start key was only in memory', err);
  }
}

/** `POST /v1/portal/guest/start-result/:stationId/:evseId`. */
interface GuestStartResult {
  result: 'session' | 'processing' | 'payment_open' | 'refused' | 'unknown';
  sessionToken?: string;
  sessionStatus?: string;
  code?: string;
  holdReleased?: boolean;
}

const LIVE_SESSION_STATUSES = new Set(['payment_authorized', 'charging']);

function askResult(
  stationId: string,
  evseId: string | number,
  startKey: string,
): Promise<GuestStartResult> {
  return api.post<GuestStartResult>(
    `/v1/portal/guest/start-result/${encodeURIComponent(stationId)}/${String(evseId)}`,
    { startKey },
  );
}

/** The server does not know what became of the start (it stopped in the middle). */
export class GuestStartUnknownError extends Error {
  constructor() {
    super('The result of the guest start is not known');
    this.name = 'GuestStartUnknownError';
  }
}

/** True when the server refused this start. Any other failure leaves its result open. */
function isRefusal(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const code = getApiErrorCode(err);
  if (code === 'GUEST_START_IN_PROGRESS') return false;
  if (err.status >= 400 && err.status < 500) return true;
  // The station refused or did not answer: the API undid the start before it said so.
  return code === 'STATION_REJECTED' || code === 'STATION_TIMEOUT';
}

/** Asks until the server gives a final answer, however long the connection is away. */
async function finalResult(
  stationId: string,
  evseId: string | number,
  startKey: string,
  signal: AbortSignal | undefined,
): Promise<GuestStartResult> {
  for (;;) {
    try {
      const answer = await askResult(stationId, evseId, startKey);
      if (answer.result !== 'processing') return answer;
    } catch (err) {
      console.warn('The result of the guest start could not be read yet', err);
    }
    await pause(signal);
  }
}

function refused(code: string, holdReleased: boolean): ApiError {
  return new ApiError(409, { code, details: { holdReleased } });
}

export interface GuestStartProgress {
  /** The reply was lost: true while the page finds out what happened. */
  onChecking: (checking: boolean) => void;
  /** Ends the questions when the page is left or gives up. The key stays for the next visit. */
  signal?: AbortSignal;
}

/**
 * Sends one step of a start and answers only with what the server knows: the started
 * session, the 3D Secure action, or a refusal (`ApiError`). A lost reply is never read
 * as a refusal.
 */
async function certainStart(
  stationId: string,
  evseId: string | number,
  send: () => Promise<GuestStartResponse>,
  { onChecking, signal }: GuestStartProgress,
): Promise<GuestStartResponse | 'payment_open'> {
  try {
    return await send();
  } catch (err) {
    if (isRefusal(err)) {
      dropStartKey(stationId, evseId);
      throw err;
    }
    const startKey = readStartKey(stationId, evseId);
    if (startKey == null) throw new GuestStartUnknownError();
    onChecking(true);
    try {
      const answer = await finalResult(stationId, evseId, startKey, signal);
      if (answer.result === 'session' && answer.sessionToken != null) {
        return { status: 'started', sessionToken: answer.sessionToken };
      }
      if (answer.result === 'payment_open') return 'payment_open';
      dropStartKey(stationId, evseId);
      if (answer.result === 'refused') {
        throw refused(answer.code ?? 'GUEST_START_CLOSED', answer.holdReleased === true);
      }
      throw new GuestStartUnknownError();
    } finally {
      onChecking(false);
    }
  }
}

/** Starts a guest session, or opens the one this device already started at the EVSE. */
export async function startGuestSession(
  stationId: string,
  evseId: string | number,
  body: Record<string, unknown>,
  progress: GuestStartProgress,
): Promise<GuestStartResponse> {
  const earlier = readStartKey(stationId, evseId);
  if (earlier != null) {
    const token = await liveGuestSession(stationId, evseId, earlier, progress);
    if (token != null) return { status: 'started', sessionToken: token };
  }
  const startKey = newStartKey(stationId, evseId);
  const answer = await certainStart(
    stationId,
    evseId,
    () =>
      api.post<GuestStartResponse>(
        `/v1/portal/guest/start/${encodeURIComponent(stationId)}/${String(evseId)}`,
        { ...body, startKey },
      ),
    progress,
  );
  if (answer !== 'payment_open') return answer;
  // The card needs the bank's step and the reply with it is lost: nothing is held.
  dropStartKey(stationId, evseId);
  throw refused('GUEST_START_CLOSED', true);
}

/** Sends the 3D Secure result; a lost reply is asked for, a lost request sent again. */
export async function confirmGuestPayment(
  stationId: string,
  evseId: string | number,
  sessionToken: string,
  details: unknown,
  progress: GuestStartProgress,
): Promise<GuestStartResponse> {
  for (;;) {
    const answer = await certainStart(
      stationId,
      evseId,
      () => submitGuestPaymentDetails(sessionToken, details),
      progress,
    );
    if (answer !== 'payment_open') return answer;
    await pause(progress.signal);
  }
}

/** The token of a session this device started here that still waits or charges. */
export async function liveGuestSession(
  stationId: string,
  evseId: string | number,
  startKey: string,
  { onChecking, signal }: GuestStartProgress,
): Promise<string | null> {
  onChecking(true);
  try {
    const answer = await finalResult(stationId, evseId, startKey, signal);
    if (
      answer.result === 'session' &&
      answer.sessionToken != null &&
      LIVE_SESSION_STATUSES.has(answer.sessionStatus ?? '')
    ) {
      return answer.sessionToken;
    }
    dropStartKey(stationId, evseId);
    return null;
  } finally {
    onChecking(false);
  }
}

/** Whether a refused start left nothing on the card: null when the server did not say. */
export function holdReleasedOf(err: unknown): boolean | null {
  if (!(err instanceof ApiError)) return null;
  const details = (err.body as { details?: { holdReleased?: unknown } } | null)?.details;
  return typeof details?.holdReleased === 'boolean' ? details.holdReleased : null;
}
