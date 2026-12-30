// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one gate before a charger is told to change to its certificate. A charger that cannot use the
// certificate is out of service from that moment until somebody goes there. So the gate, not the
// start of a run, limits how many can be out at once: whatever a charger waited for before (a car,
// its connection, an OCPP server that started again), it passes here last. Batches and automatic
// renewals share it. What an operator starts on one charger with a click does not: a person looks
// at that charger. Pure; certificate-gate-sql.ts reads the facts.

import { URGENT_RENEWAL_DAYS } from '@evtivity/lib/certificate-renewal';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Changing at the same time over all batches and automatic renewals; a larger group raises it. */
export const MAX_CHANGING = 20;
/** A charger is back from its change within three minutes; after five no other renewal starts. */
export const MISSING_AFTER_MS = 5 * 60 * 1000;
/** After a loss automatic renewals wait this long for an operator. */
export const RENEWALS_WAIT_MS = 3 * 24 * 60 * 60 * 1000;
/** With fewer days left the wait gets shorter. */
export const SHORTER_WAIT_DAYS = 30;

/** So close to the end all places are used, whatever was lost. */
export const LAST_DAYS = 3;

/** All batches and automatic renewals together. */
export interface AllChanging {
  /** Told to change, and their run has not ended; not while one waits online for a car. */
  changing: number;
  /** Of these: not lost, so back within minutes or lost then. */
  moving: number;
  /** Of the moving ones: gone for longer than a change takes (`MISSING_AFTER_MS`), not lost yet. */
  missing: number;
  /** Did not come back, and no operator went on without them. */
  lost: number;
  /** When the last one of them left. */
  lostSince: Date | null;
  /** Told to change after that loss was known, and back. */
  returned: number;
  /** Chargers whose certificate of the CSMS ends within `SHORTER_WAIT_DAYS`. */
  endingSoon: number;
  /** Of the batches that run. */
  largestGroup: number;
}

export interface GateFacts {
  /** The batch of the run; null for an automatic renewal. */
  batch: { running: boolean; groupSize: number; changing: number; lost: number } | null;
  /** The end of the certificate an automatic renewal replaces; null once it has ended. */
  certificateEnds: Date | null;
  all: AllChanging;
}

/** Why the gate is closed. */
export type GateClosed =
  | 'batch_not_running'
  /** One did not come back: no batch goes on until an operator has looked. */
  | 'charger_lost'
  | 'too_many_changing';

/**
 * How long a renewal waits after a loss: three days. Less than 30 days before the end of its
 * certificate only half of its share of the time left, because each of the others that end soon may
 * be the next loss and make all of them wait again. Less than 14 days before the end it does not
 * wait: it loses its connection anyway, and those days belong to asking everybody once.
 */
export function waitAfterLoss(daysLeft: number, endingSoon: number): number {
  if (daysLeft >= SHORTER_WAIT_DAYS) return RENEWALS_WAIT_MS;
  if (daysLeft < URGENT_RENEWAL_DAYS) return 0;
  return Math.min(RENEWALS_WAIT_MS, (daysLeft * DAY_MS) / (2 * Math.max(1, endingSoon)));
}

/** How many change at the same time after a loss: 1, and twice as many once as many came back. */
export const renewalStep = (returned: number): number =>
  Math.min(MAX_CHANGING, 2 ** Math.floor(Math.log2(returned + 1)));

/** How many more automatic renewals may change now (S8). */
export function freeRenewals(all: AllChanging, certificateEnds: Date | null, now: Date): number {
  const daysLeft =
    certificateEnds == null ? 0 : (certificateEnds.getTime() - now.getTime()) / DAY_MS;
  // Everybody who is not renewed by then is lost anyway, so being careful costs more than it saves.
  if (daysLeft < LAST_DAYS) return MAX_CHANGING - all.moving;
  // Perhaps the next loss: it is known in some minutes, and the steps must not grow over it.
  if (all.missing > 0) return 0;
  if (all.lost === 0) return Math.max(MAX_CHANGING, all.largestGroup) - all.changing;
  const since = all.lostSince == null ? 0 : now.getTime() - all.lostSince.getTime();
  if (since < waitAfterLoss(daysLeft, all.endingSoon)) return 0;
  return renewalStep(all.returned) - all.moving;
}

/** Whether one more charger may change now; null when it may. */
export function outageGate(
  { batch, certificateEnds, all }: GateFacts,
  now: Date,
): GateClosed | null {
  if (batch == null) {
    if (freeRenewals(all, certificateEnds, now) > 0) return null;
    return all.lost > 0 ? 'charger_lost' : 'too_many_changing';
  }
  if (!batch.running) return 'batch_not_running';
  if (all.lost > 0 || batch.lost > 0) return 'charger_lost';
  if (batch.changing >= batch.groupSize) return 'too_many_changing';
  return all.changing >= Math.max(MAX_CHANGING, all.largestGroup) ? 'too_many_changing' : null;
}

/** What stands in the way of the change of a Local Controller, or of a charger behind one (S17). */
export interface ControllerFacts {
  /**
   * Another one is changing right now and is expected back: any controller for a controller, its
   * connected chargers too; for a charger its own controller.
   */
  moving: boolean;
  /** Another controller did not come back, and nobody has looked at it. */
  lost: boolean;
  /** The end of the certificate this run renews; undefined when it renews none, null once ended. */
  certificateEnds: Date | null | undefined;
  startedBy: string;
}

/**
 * A controller takes its chargers with it, so two never change at the same time, whoever started it.
 * One that is lost holds the next one back too, until an operator has looked. Not a renewal in its
 * last days: that controller and its site would be out as well. Not a controller that was just set up
 * with a code: its chargers may be out until it has its certificate.
 */
export function controllerGate(
  { moving, lost, certificateEnds, startedBy }: ControllerFacts,
  now: Date,
): GateClosed | null {
  if (moving) return 'too_many_changing';
  if (!lost || startedBy === 'setup_code') return null;
  if (certificateEnds === undefined) return 'charger_lost';
  const left = certificateEnds == null ? 0 : certificateEnds.getTime() - now.getTime();
  return left < LAST_DAYS * DAY_MS ? null : 'charger_lost';
}
