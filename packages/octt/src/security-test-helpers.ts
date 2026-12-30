// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { resolveVerifyServerCertificate } from '@evtivity/css/ocpp-client';
import type { TestContext } from './types.js';

/** A fresh passwordString of `length` characters (16-20 for 1.6, up to 40 for 2.1). */
export function newTestPassword(length = 20): string {
  return ('OCTT' + randomBytes(32).toString('hex')).slice(0, length);
}

/**
 * Drops the test client's connection and reconnects with new settings, as a
 * station does after accepting a new password or security profile. Resolves
 * true once connected, false after the timeout.
 */
export function reconnectWith(
  ctx: TestContext,
  settings: { password?: string; securityProfile?: number; serverUrl?: string },
  timeoutMs = 40_000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, timeoutMs);
    ctx.client.setDisconnectedHandler(() => {});
    ctx.client.setConnectedHandler(() => {
      clearTimeout(timer);
      resolve(true);
    });
    ctx.client.updateConnection(settings);
    ctx.client.simulateConnectionLoss();
  });
}

/**
 * Opens a separate WebSocket with the given credentials and reports the HTTP
 * status of a rejected upgrade (101 when it was accepted).
 */
export function tryConnect(
  ctx: TestContext,
  opts: { serverUrl: string; password?: string },
): Promise<number> {
  return new Promise((resolve) => {
    const headers: Record<string, string> =
      opts.password != null
        ? {
            authorization:
              'Basic ' + Buffer.from(`${ctx.stationId}:${opts.password}`).toString('base64'),
          }
        : {};
    // Same TLS verification as the test client (OcppClient): on unless disabled, trusting the run's CSMS CA.
    const ws = new WebSocket(`${opts.serverUrl}/${ctx.stationId}`, [ctx.client.protocol], {
      headers,
      rejectUnauthorized: resolveVerifyServerCertificate(undefined),
      ...(ctx.config.tlsCaCert != null ? { ca: ctx.config.tlsCaCert } : {}),
    });
    ws.on('open', () => {
      ws.close();
      resolve(101);
    });
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      res.resume();
      ws.terminate();
    });
    ws.on('error', () => {
      resolve(0);
    });
  });
}

/** Outcome of an HTTP upgrade request offering a list of WebSocket subprotocols. */
export interface SubprotocolAttempt {
  /** The CSMS answered 101 Switching Protocols. */
  upgraded: boolean;
  /** HTTP status of the answer (101 when upgraded, 0 when there was none). */
  status: number;
  /** Sec-WebSocket-Protocol of the upgrade response, null when absent. */
  protocol: string | null;
}

/**
 * Opens a separate WebSocket for the test station offering `protocols` in
 * Sec-WebSocket-Protocol (in that order) and reports whether the CSMS upgraded
 * and which subprotocol its response selected. The socket is closed again.
 */
export function trySubprotocols(
  ctx: TestContext,
  protocols: string[],
  timeoutMs = 10_000,
): Promise<SubprotocolAttempt> {
  return new Promise((resolve) => {
    let upgrade: SubprotocolAttempt | null = null;
    const ws = new WebSocket(`${ctx.config.serverUrl}/${ctx.stationId}`, protocols, {
      rejectUnauthorized: resolveVerifyServerCertificate(undefined),
      ...(ctx.config.tlsCaCert != null ? { ca: ctx.config.tlsCaCert } : {}),
    });
    const finish = (attempt: SubprotocolAttempt): void => {
      clearTimeout(timer);
      ws.terminate();
      resolve(attempt);
    };
    const timer = setTimeout(() => {
      finish(upgrade ?? { upgraded: false, status: 0, protocol: null });
    }, timeoutMs);
    // Emitted on the 101 response, before ws checks the selected subprotocol.
    ws.on('upgrade', (res) => {
      const header = res.headers['sec-websocket-protocol'];
      upgrade = {
        upgraded: true,
        status: 101,
        protocol: typeof header === 'string' ? header : null,
      };
    });
    ws.on('open', () => {
      finish(upgrade ?? { upgraded: true, status: 101, protocol: ws.protocol || null });
    });
    ws.on('unexpected-response', (_req, res) => {
      res.resume();
      finish({ upgraded: false, status: res.statusCode ?? 0, protocol: null });
    });
    ws.on('error', () => {
      finish(upgrade ?? { upgraded: false, status: 0, protocol: null });
    });
  });
}

/**
 * Bound for waits on CSMS state a test station's message produces
 * asynchronously (connection record, EVSE rows). Generous because the wait
 * ends as soon as the state is there, and a loaded CSMS takes seconds.
 */
export const CSMS_STATE_TIMEOUT_MS = 30_000;

/**
 * Waits until the CSMS has marked the test station online. The connection is
 * recorded asynchronously, so an operator action sent right after
 * BootNotification could otherwise see the station as offline.
 */
export async function waitForOnline(
  ctx: TestContext,
  timeoutMs = CSMS_STATE_TIMEOUT_MS,
): Promise<boolean> {
  if (ctx.callApi == null || ctx.stationDbId == null) return false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await ctx.callApi('GET', `/stations/${ctx.stationDbId}`);
    if (res.body['isOnline'] === true) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

/**
 * Waits until the CSMS knows the station's EVSE `evseId`. The StatusNotification
 * projection creates the EVSE row after the CALLRESULT, so a request for the
 * EVSE sent right after it can get an unknown EVSE. Returns null when the EVSE
 * exists, or why the wait failed.
 */
export async function waitForEvse(
  ctx: TestContext,
  evseId: number,
  timeoutMs = CSMS_STATE_TIMEOUT_MS,
): Promise<string | null> {
  if (ctx.callApi == null || ctx.stationDbId == null) return 'API client not available';
  const deadline = Date.now() + timeoutMs;
  let status = 0;
  while (Date.now() < deadline) {
    const res = await ctx.callApi('GET', `/stations/${ctx.stationDbId}/connectors`);
    status = res.status;
    const evses = Array.isArray(res.body) ? (res.body as { evseId?: unknown }[]) : [];
    if (evses.some((evse) => evse.evseId === evseId)) return null;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return `EVSE ${String(evseId)} not known to the CSMS within ${String(timeoutMs / 1000)} s (HTTP ${String(status)})`;
}

/**
 * Signs the station's pending CSR the way an operator does with the manual PKI
 * provider (Certificates > CSR requests > Sign), so the CSMS sends
 * CertificateSigned. Returns an error description, or null on success.
 */
export async function signPendingCsr(
  ctx: TestContext,
  certificateChain: string,
): Promise<string | null> {
  if (ctx.callApi == null || ctx.stationDbId == null) return 'API client not available';
  const list = await ctx.callApi(
    'GET',
    `/pnc/csr-requests?stationId=${ctx.stationDbId}&status=pending&limit=1`,
  );
  const csr = (list.body['data'] as { id?: string | number }[] | undefined)?.[0];
  if (csr?.id == null) return `No pending CSR (HTTP ${String(list.status)})`;
  const signed = await ctx.callApi('POST', `/pnc/csr-requests/${String(csr.id)}/sign`, {
    signedCertificateChain: certificateChain,
  });
  if (signed.status === 200) return null;
  const { code, problem } = signed.body as { code?: string; problem?: string };
  return ['Sign failed: HTTP', signed.status, code, problem]
    .filter((part) => part != null)
    .join(' ');
}

/** Polls `received` until it returns true or the timeout passes. */
export async function waitFor(received: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!received() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return received();
}

/** OCPP passwordString characters (OCPP 2.1 Part 2 2.1.4). */
export function isPasswordString(value: string): boolean {
  return /^[a-zA-Z0-9*\-_=:+|@.]+$/.test(value);
}
