// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Many chargers for the simulations of certificate batches and renewals. Every run is moved by the
// function the worker decides with (`advanceInstall`); only the database and the chargers are a
// model. The caller owns the clock, the gate and what happens around the chargers.

import type { GateClosed } from '../../certificate-gate.js';
import { NOT_BACK_AFTER_MS, advanceInstall } from '../../certificate-install-step.js';
import type { CommandAnswer, InstallFacts, InstallRun } from '../../certificate-install-step.js';

const MINUTE = 60_000;

export interface FleetCharger {
  run: InstallRun | null;
  profile: number;
  pending: boolean;
  online: boolean;
  disconnectedAt: number;
  connectedAt: number;
  /** A car is there until then. */
  carUntil: number;
  /** The certificate of its run. */
  certificate: { sentAt: number } | null;
  /** It holds what it was told to use: from its next connection on it uses it. */
  told: boolean;
  /** Cannot connect with it. */
  bad: boolean;
  /** Connects again by itself when it has a new certificate (A02.FR.08). */
  reconnects: boolean;
  out: boolean;
  /** Comes back at this moment, unless it is out. */
  backAt: number | null;
  /** When the worker looks at its run again. */
  nextLook: number;
}

export const newCharger = (now: number, profile: number): FleetCharger => ({
  run: null,
  profile,
  pending: false,
  online: true,
  disconnectedAt: 0,
  connectedAt: now - 24 * 60 * MINUTE,
  carUntil: 0,
  certificate: null,
  told: false,
  bad: false,
  reconnects: true,
  out: false,
  backAt: null,
  nextLook: 0,
});

export const newRun = (now: number, profile: number): InstallRun => ({
  state: 'queued',
  tries: 0,
  createdAt: new Date(now),
  stateSince: new Date(now),
  deadlineAt: null,
  requestedAt: null,
  restartSentAt: null,
  progress: { fromProfile: profile },
});

export const runEnded = ({ run }: FleetCharger): boolean =>
  run != null && ['done', 'failed', 'cancelled'].includes(run.state);

/** `TAKES_A_PLACE` of certificate-gate-sql.ts. */
export const takesPlace = (c: FleetCharger): boolean =>
  c.run?.progress.changing != null &&
  !runEnded(c) &&
  (!c.online || c.run.progress.released == null);

/** `LOST` of certificate-gate-sql.ts, for a run that is open or ended. */
export const isLost = (c: FleetCharger, now: number): boolean =>
  c.run?.progress.changing != null &&
  c.run.state !== 'done' &&
  !c.online &&
  now - c.disconnectedAt >= NOT_BACK_AFTER_MS;

/** It leaves, and comes back after some minutes with what it was told to use. */
export function reconnect(c: FleetCharger, now: number, minutes: number): void {
  c.online = false;
  c.disconnectedAt = now;
  c.backAt = now + minutes * MINUTE;
  if (c.told && c.bad) c.out = true;
}

export function comeBack(c: FleetCharger, now: number): void {
  c.backAt = null;
  if (c.out) return;
  c.online = true;
  c.connectedAt = now;
  if (c.told) c.profile = 3;
}

export interface FleetContext {
  protocol: 'ocpp1.6' | 'ocpp2.1';
  now: number;
  mayStart: (c: FleetCharger) => boolean;
  gate: (c: FleetCharger) => GateClosed | null;
  /** It just got its place. */
  onPlace?: (c: FleetCharger) => void;
  /** Something the gate counts has changed. */
  onChange: () => void;
}

/** `startChange` of certificate-install.ts. */
function takePlace(c: FleetCharger, run: InstallRun, context: FleetContext): boolean {
  const { released, ...progress } = run.progress;
  if (progress.changing != null && released == null) return true;
  if (context.gate(c) != null) return false;
  c.run = { ...run, progress: { ...progress, changing: new Date(context.now).toISOString() } };
  context.onChange();
  context.onPlace?.(c);
  return true;
}

/** The charger, and what the worker does around a command. */
function command(
  c: FleetCharger,
  send: NonNullable<CommandAnswer['command']>,
  context: FleetContext,
): CommandAnswer {
  const { now, protocol } = context;
  const say = (outcome: CommandAnswer['outcome'], more: Partial<CommandAnswer> = {}) => ({
    command: send,
    outcome,
    detail: null,
    ...more,
  });
  const run = c.run;
  if (run == null) throw new Error('no run');
  if (!c.online) return say('offline');
  const renewal = c.profile === 3;
  const interrupts =
    ['switch_profile', 'restart', 'close_connection'].includes(send) ||
    (renewal && send === 'request_certificate');
  if (interrupts) {
    // The last look before it goes out.
    if (c.carUntil > now && send !== 'switch_profile') return say('not_sent');
    if (!takePlace(c, run, context)) return say('held');
  }
  switch (send) {
    case 'check_support':
      return say('accepted', {
        support: { oneRootOnly: false, maxChainLength: null, listsRoots: true },
      });
    case 'check_roots':
      return say('accepted', { roots: { listed: true, server: true, authority: true } });
    case 'request_certificate':
      c.certificate = { sentAt: now };
      if (renewal) {
        c.told = true;
        if (c.reconnects) reconnect(c, now, 1);
      }
      return say('accepted');
    case 'switch_profile':
      if (c.run != null) {
        c.run = { ...c.run, progress: { ...c.run.progress, prioritySent: true } };
      }
      c.pending = true;
      c.told = true;
      if (protocol === 'ocpp1.6') reconnect(c, now, 2);
      return say('accepted');
    case 'restart':
    case 'close_connection':
      reconnect(c, now, 2);
      return say('accepted');
    default:
      return say('accepted');
  }
}

const factsOf = (
  c: FleetCharger,
  answer: CommandAnswer | null,
  { now, protocol, mayStart, gate }: FleetContext,
): InstallFacts => ({
  station: {
    blocked: false,
    protocol,
    securityProfile: c.profile,
    pendingSecurityProfile: c.pending ? 3 : null,
    online: c.online,
    connectedAt: new Date(c.connectedAt),
    connectedSecurityProfile: c.profile,
    connectedCertificateId: null,
    connectedWithOurs: false,
    connectedTls: true,
    gatewayRoot: null,
    startedAt: null,
    charging: c.online && c.carUntil > now,
    nameProblem: null,
    behindController: false,
    controllerNotReady: false,
    member: false,
    controller: false,
    otherController: false,
    ocppInterface: null,
  },
  mayStart: mayStart(c),
  gate: gate(c),
  authority: { id: 'cca_1', trustedEverywhere: true, signsByHand: false, rsaOnly: false },
  rsaAuthority: false,
  server: {
    rootFingerprint: 'SR',
    rootProven: true,
    tlsUrl: 'wss://ocpp.example.com',
    addressProblem: null,
  },
  request: null,
  certificate:
    c.certificate == null
      ? null
      : {
          id: 1,
          status: 'active',
          sent: true,
          forRsaKey: false,
          sentAt: new Date(c.certificate.sentAt),
          confirmed: true,
          refused: false,
          refusedReason: null,
          used: c.told && c.online && c.connectedAt > c.certificate.sentAt,
          discarded: false,
          trustedEverywhere: true,
        },
  answer,
});

/** One look of the worker at the run of a charger, until it waits or ends. */
export function look(c: FleetCharger, context: FleetContext): void {
  const now = new Date(context.now);
  let answer: CommandAnswer | null = null;
  for (let step = 0; step < 30 && c.run != null && !runEnded(c); step++) {
    const { run }: { run: InstallRun } = c as { run: InstallRun };
    const decision = advanceInstall(run, factsOf(c, answer, context), now);
    answer = null;
    c.run = {
      ...run,
      state: decision.next,
      stateSince: decision.next === run.state ? run.stateSince : now,
      tries: decision.tries,
      deadlineAt: decision.deadlineAt,
      restartSentAt: decision.restartSentAt,
      requestedAt: decision.send === 'request_certificate' ? now : run.requestedAt,
      progress: { ...decision.progress, ...(decision.send == null ? {} : decision.marks) },
    };
    if (runEnded(c) || c.run.progress.released !== run.progress.released) context.onChange();
    c.nextLook = decision.nextActionAt?.getTime() ?? Infinity;
    if (decision.send != null) answer = command(c, decision.send, context);
    else if (c.nextLook > context.now) return;
  }
}
