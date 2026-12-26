// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * CPO auto-session loop.
 *
 * When OCPI_SIM_AUTO_SESSION=true and the simulator runs as CPO, this module
 * pushes a location once at startup, then on each interval:
 *   1. Pushes an ACTIVE session to the eMSP sessions receiver
 *   2. Waits OCPI_SIM_SESSION_DURATION seconds
 *   3. Pushes a COMPLETED session update
 *   4. POSTs a CDR to the eMSP CDR receiver
 *
 * No OCPP station is required. This exercises only the eMSP receiver stack.
 */

import { state, findPartnerEndpoint } from './state.js';
import { ocpiPut, ocpiPost } from './client.js';
import { simCdr, simLocation, simLocationId, simSession, testToken } from './cpo-objects.js';

export const AUTO_SESSION = process.env['OCPI_SIM_AUTO_SESSION'] === 'true';
const INTERVAL_SECONDS = Number(process.env['OCPI_SIM_SESSION_INTERVAL'] ?? 60);
const DURATION_SECONDS = Number(process.env['OCPI_SIM_SESSION_DURATION'] ?? 30);

let running = false;
let loopTimer: ReturnType<typeof setTimeout> | null = null;

async function pushLocation(): Promise<void> {
  const url = findPartnerEndpoint('locations', 'RECEIVER');
  if (url == null) {
    console.error(
      '[auto-session] eMSP locations receiver endpoint not found, skipping initial location push',
    );
    return;
  }

  const locId = simLocationId();
  await ocpiPut(`${url}/${state.countryCode}/${state.partyId}/${locId}`, simLocation());
  console.log(`[auto-session] Pushed location ${locId}`);
}

async function runSession(): Promise<void> {
  const sessionsUrl = findPartnerEndpoint('sessions', 'RECEIVER');
  const cdrsUrl = findPartnerEndpoint('cdrs', 'RECEIVER');

  if (sessionsUrl == null) {
    console.error('[auto-session] eMSP sessions receiver endpoint not found');
    return;
  }
  if (cdrsUrl == null) {
    console.error('[auto-session] eMSP CDRs receiver endpoint not found');
    return;
  }

  const sessionId = `SIM-SESSION-${Date.now().toString()}`;
  const startTime = new Date();
  const token = testToken();

  // Push ACTIVE session
  const sessionUrl = `${sessionsUrl}/${state.countryCode}/${state.partyId}/${sessionId}`;
  await ocpiPut(
    sessionUrl,
    simSession({ id: sessionId, token, kwh: 0, status: 'ACTIVE', start: startTime }),
  );
  console.log(`[auto-session] Session ${sessionId} ACTIVE`);

  // Wait for session to "complete"
  await new Promise<void>((resolve) => {
    setTimeout(resolve, DURATION_SECONDS * 1000);
  });

  if (!running) return;

  // Calculate totals based on elapsed time
  const endTime = new Date();
  const durationHours = (endTime.getTime() - startTime.getTime()) / 3_600_000;
  const totalKwh = Number((22 * durationHours).toFixed(3)); // 22 kW charger

  // Push COMPLETED session
  await ocpiPut(
    sessionUrl,
    simSession({ id: sessionId, token, kwh: totalKwh, status: 'COMPLETED', start: startTime }),
  );
  console.log(`[auto-session] Session ${sessionId} COMPLETED (${String(totalKwh)} kWh)`);

  // Push CDR
  const cdrId = `SIM-CDR-${Date.now().toString()}`;
  await ocpiPost(
    cdrsUrl,
    simCdr({ id: cdrId, token, kwh: totalKwh, start: startTime, end: endTime, sessionId }),
  );
  console.log(`[auto-session] CDR ${cdrId} pushed`);
}

async function loop(): Promise<void> {
  if (!running) return;

  try {
    await runSession();
  } catch (err) {
    console.error('[auto-session] Session error:', err);
  }

  loopTimer = setTimeout(() => {
    void loop();
  }, INTERVAL_SECONDS * 1000);
}

export async function startAutoSessionLoop(): Promise<void> {
  if (!AUTO_SESSION) return;
  if (state.role !== 'cpo') {
    console.warn('[auto-session] OCPI_SIM_AUTO_SESSION=true but role is not CPO, skipping');
    return;
  }

  running = true;
  console.log(
    `[auto-session] Starting CPO auto-session loop ` +
      `(interval=${String(INTERVAL_SECONDS)}s, duration=${String(DURATION_SECONDS)}s)`,
  );

  try {
    await pushLocation();
  } catch (err) {
    console.error('[auto-session] Failed to push initial location:', err);
  }

  // Start first session immediately
  loopTimer = setTimeout(() => {
    void loop();
  }, 0);
}

export function stopAutoSessionLoop(): void {
  running = false;
  if (loopTimer != null) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }
  console.log('[auto-session] Auto-session loop stopped');
}
