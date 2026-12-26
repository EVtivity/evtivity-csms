// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TransactionBuffer } from '../transaction-buffer.js';
import type { ProjectionQueue } from '../projection-queue.js';

/**
 * Per-session CostUpdated dispatch throttle. A session is due when the
 * interval has passed since its last sent CostUpdated; a session never sent
 * counts as last sent at epoch 0.
 */
export class CostUpdatedThrottle {
  private readonly lastSentAt = new Map<string, number>();

  constructor(private readonly intervalMs: number) {}

  due(sessionId: string, now: number): boolean {
    const last = this.lastSentAt.get(sessionId) ?? 0;
    return now - last >= this.intervalMs;
  }

  markSent(sessionId: string, now: number): void {
    this.lastSentAt.set(sessionId, now);
  }

  /** Frees the entry of an ended session, so the map does not grow unbounded. */
  forget(sessionId: string): void {
    this.lastSentAt.delete(sessionId);
  }
}

/** What the per-fleet credit throttle bounds (plan S8, P6). */
export type FleetCreditThrottleKind =
  /** The running notice check (the fleet-wide exposure aggregate). */
  | 'notices'
  /** The running usage limit alert check of a fleet's sessions. */
  | 'usage';

/**
 * Per-fleet, in-process throttle of the fleet credit work a meter reading triggers: each kind
 * runs at most once per interval and fleet.
 */
export class FleetCreditThrottle {
  private readonly lastAt = new Map<string, number>();

  constructor(private readonly intervalMs: number) {}

  due(kind: FleetCreditThrottleKind, fleetId: string, now: number): boolean {
    const last = this.lastAt.get(`${kind}:${fleetId}`);
    return last == null || now - last >= this.intervalMs;
  }

  mark(kind: FleetCreditThrottleKind, fleetId: string, now: number): void {
    this.lastAt.set(`${kind}:${fleetId}`, now);
  }
}

/**
 * The session projection state, created once per registerProjections call:
 * buffered out-of-order transaction events, the per-lane projection queue,
 * the CostUpdated throttle, and the per-fleet credit throttle.
 */
export interface SessionLifecycleState {
  readonly txBuffer: TransactionBuffer;
  readonly projectionQueue: ProjectionQueue;
  readonly costUpdated: CostUpdatedThrottle;
  readonly fleetCredit: FleetCreditThrottle;
  /**
   * Per-session throttle of the energy limit read a meter reading triggers, at
   * most once per interval.
   */
  readonly energyLimit: CostUpdatedThrottle;
  /**
   * When a charge under a reused transaction id was last told to stop, by `transactionKey`. It
   * only spaces the requests: `reusedTransaction` decides from the database.
   */
  readonly reusedIdStops: Map<string, number>;
}
