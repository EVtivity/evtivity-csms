// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Self-heal watchdog tuning for SimulatorManager. The 5s sync poll restarts a
// station that has been running past STUCK_GRACE_MS without becoming ready
// (booted Accepted + reported connector status). This recovers stations that
// jammed during a cold-start connection storm, where they boot but never
// complete the StatusNotification sweep, leaving their connectors stuck at the
// seeded Unavailable.

// How long a station may be continuously not-ready before it counts as stuck.
export const STUCK_GRACE_MS = 45_000;

// Cap restarts per poll so healing a large jammed fleet does not recreate the
// same simultaneous-reconnect herd that caused the jam.
export const MAX_HEAL_PER_TICK = 25;

// Stop restarting a single station after this many heals: if restarts have not
// fixed it, the cause is not something a restart can address.
export const MAX_HEAL_ATTEMPTS = 5;

export interface StuckCheckState {
  ready: boolean;
  notReadyMs: number;
  bootStatus: 'Accepted' | 'Pending' | 'Rejected' | null;
  healAttempts: number;
  // True when chaos goOffline deliberately parked the station offline.
  offline: boolean;
  // True while the station's WebSocket to the CSMS is open.
  connected: boolean;
}

// A station is stuck (and worth restarting) only when it is not ready, has been
// so past the grace period, is not deliberately offline (chaos goOffline), is
// not deliberately held at Pending/Rejected boot (a restart cannot change an
// onboarding decision), is not reconnecting after a connection loss, and has
// not already exhausted its restart budget.
//
// Reconnecting: a station that booted Accepted and lost its socket (a CSMS
// outage or restart) is retried by its own client, and it keeps its
// transactions and its offline queue meanwhile. A restart would drop both:
// the queued TransactionEvents were lost and the transaction later ended with
// seqNo 1 (seen after a 3-minute OCPP outage). Only a
// connected station that booted but never finished its sweep is jammed.
export function isStationStuck(s: StuckCheckState): boolean {
  if (s.ready) return false;
  if (s.offline) return false;
  if (!s.connected && s.bootStatus === 'Accepted') return false;
  if (s.notReadyMs <= STUCK_GRACE_MS) return false;
  if (s.bootStatus === 'Pending' || s.bootStatus === 'Rejected') return false;
  if (s.healAttempts >= MAX_HEAL_ATTEMPTS) return false;
  return true;
}
