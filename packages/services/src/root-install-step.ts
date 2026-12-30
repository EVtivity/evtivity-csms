// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one decision of a run of a batch "Install Server Root": the root of the next server
// certificate, or of a gateway, goes to a station that must trust it before anything changes. Pure,
// like certificate-install-step.ts, whose waits it shares. A station on TLS then reconnects once
// under the gate: only that shows that it still trusts its present connection.

import {
  MAX_RUN_MS,
  MAX_TRIES,
  NOT_BACK_AFTER_MS,
  RESTART_AGAIN_AFTER_MS,
  WAIT_FOR_CAR_MS,
  WAIT_FOR_SERVERS_MS,
  ageFrom,
  arrangeRoots,
  away,
  behindGateway,
  connectionUnknown,
  dateOf,
  fail,
  go,
  hold,
  isFinal,
  later,
  learnRoot,
  mayChange,
  offline,
  owesUnseen,
  passed,
  queued,
  send,
  stay,
  triesAfter,
  waitForAnswer,
  waitsForServerRoot,
  withGatewayRoot,
  withWaits,
  withoutUnsent,
} from './certificate-install-step.js';
import type {
  FailureReason,
  InstallDecision,
  InstallFacts,
  InstallRun,
} from './certificate-install-step.js';
import type { RootPlan } from './root-order.js';
import type { RootState } from './root-state.js';

/** What the root is for: the next server certificate, or a gateway before the OCPP server. */
export type RootFor = 'server' | 'gateway';

export interface RootInstallFacts extends InstallFacts {
  root: {
    fingerprint: string;
    rootFor: RootFor;
    /** What `rootState` says about it on this station. */
    state: RootState;
    /** It is on the list, and its batch was not cancelled. */
    wanted: boolean;
  };
}

/** What keeps a root from a station, known without asking it. The preview of a batch asks the same. */
export function rootObstacle(
  { station, server }: Pick<RootInstallFacts, 'station' | 'server'>,
  { rootFor }: Pick<RootInstallFacts['root'], 'rootFor'>,
): FailureReason | null {
  if (station.blocked) return 'blocked';
  // It trusts the certificate of its Local Controller, not the one of the OCPP server.
  if (station.behindController || station.member) return 'behind_controller';
  if (station.otherController) return 'other_controller';
  const gateway = behindGateway(station);
  if (rootFor === 'gateway') {
    const direct = station.securityProfile !== 2 || station.connectedTls === true;
    return direct ? 'not_behind_gateway' : null;
  }
  // Its built-in roots, by which it trusts the gateway, may be gone with the first one installed.
  if (gateway) return station.gatewayRoot == null ? 'gateway_ends_encryption' : null;
  return server.rootFingerprint == null ? 'server_root_unknown' : null;
}

/** Decides what a root run does next. */
export function advanceRootInstall(
  run: InstallRun,
  stored: RootInstallFacts,
  now: Date,
): InstallDecision {
  const facts = withGatewayRoot(run, stored);
  return withWaits(decide(run, facts, now), facts, now);
}

function decide(run: InstallRun, facts: RootInstallFacts, now: Date): InstallDecision {
  if (isFinal(run.state)) return { ...stay(run, null, now), nextActionAt: null };
  if (passed(ageFrom(run), MAX_RUN_MS, now)) return fail(run, 'took_too_long', now);
  switch (run.state) {
    case 'queued':
      return queued(run, facts, now);
    case 'installed':
      return restart(run, facts, now);
    case 'returning':
    case 'not_back':
      return returning(run, facts, now);
    default:
      return preparing(run, facts, now);
  }
}

const done = (run: InstallRun, now: Date): InstallDecision => ({
  ...stay(run, null, now),
  next: 'done',
  nextActionAt: null,
  deadlineAt: null,
});

/** The next root did not go out yet, and must not any more. */
const withdrawn = ({ progress }: InstallRun, { root }: RootInstallFacts): boolean =>
  !root.wanted && progress.nextRootSent !== true;

function preparing(before: InstallRun, facts: RootInstallFacts, now: Date): InstallDecision {
  const { station, server, answer } = facts;
  if (!station.online || connectionUnknown(facts)) return offline(before, now);
  if (before.progress.owesRoot !== true) {
    if (withdrawn(before, facts)) return fail(before, 'root_withdrawn', now);
    const problem = rootObstacle(facts, facts.root);
    if (problem === 'server_root_unknown') {
      // The servers show different roots while their certificate changes.
      const held = hold(before, 'waiting_for_servers', WAIT_FOR_SERVERS_MS, now);
      return held ?? fail(before, problem, now);
    }
    if (problem != null) return fail(before, problem, now);
  }

  // What it learned is about the root of the server of then.
  const { serverRootSent, ...rest } = before.progress;
  const same = rest.serverRootFingerprint === server.rootFingerprint;
  const gatewayRoot = rest.gatewayRoot ?? (behindGateway(station) ? station.gatewayRoot : null);
  let run: InstallRun = {
    ...before,
    progress: {
      ...rest,
      ...(same && serverRootSent === true ? { serverRootSent } : {}),
      ...(gatewayRoot == null ? {} : { gatewayRoot }),
      serverRootFingerprint: server.rootFingerprint,
    },
  };
  run = withoutUnsent(run, answer);
  const waiting = waitForAnswer(run, answer, now);
  if (waiting != null) return waiting;
  const rooted = learnRoot(run, answer, now);
  if ('next' in rooted) return oneRootOnly(rooted);
  if (rooted !== run) {
    run = rooted;
  } else if (answer?.outcome === 'no_answer' && !owesUnseen(run, answer)) {
    return fail(run, 'no_answer', now);
  } else if (answer?.command === 'check_support') {
    if (answer.outcome !== 'accepted' || answer.support == null) {
      return fail(run, 'not_supported', now, { detail: answer.detail });
    }
    run = {
      ...run,
      tries: 0,
      deadlineAt: null,
      progress: { ...run.progress, support: answer.support },
    };
  } else if (answer != null) {
    run = { ...run, ...triesAfter(run), deadlineAt: null };
  }
  if (withdrawn(run, facts)) {
    // Only the root of its connection still goes to it.
    const endsWith = run.progress.endsWith ?? 'root_withdrawn';
    run = { ...run, progress: { ...run.progress, endsWith } };
  }
  if (run.progress.support == null) return send(run, 'check_support', now);
  return arrange(run, facts, now);
}

/** It takes only one that its present root signed. */
const oneRootOnly = (decision: InstallDecision): InstallDecision =>
  decision.reason === 'next_root_refused' && decision.progress.support?.oneRootOnly === true
    ? { ...decision, reason: 'one_root_only' }
    : decision;

function plan({ progress }: InstallRun, facts: RootInstallFacts): RootPlan | FailureReason {
  const { station, server, root } = facts;
  const lists = progress.support?.listsRoots === true;
  if (behindGateway(station)) {
    // Nobody could see that it lost the root of the gateway.
    if (!lists && progress.owesRoot !== true) return 'gateway_root_unseen';
    const other = progress.gatewayRoot != null && progress.gatewayRoot !== root.fingerprint;
    return { present: other ? 'gateway' : null, presentProven: true, adds: ['next'], lists };
  }
  // A station that holds one root only judges by itself (M05.FR.09 to 13).
  const known =
    root.rootFor === 'server' &&
    progress.support?.oneRootOnly !== true &&
    server.rootFingerprint !== root.fingerprint;
  return {
    present: known ? 'server' : null,
    presentProven: server.rootProven && station.connectedTls === true,
    adds: ['next'],
    lists,
  };
}

/** Every root in its place, and then the proof: a restart, and one more list. */
function arrange(run: InstallRun, facts: RootInstallFacts, now: Date): InstallDecision {
  if (waitsForServerRoot(run, facts)) return stay(run, 'waiting_for_servers', now);
  const roots = plan(run, facts);
  if (typeof roots === 'string') return fail(run, roots, now);
  const arranged = arrangeRoots(run, facts, roots, now);
  if ('next' in arranged) {
    if (arranged.send !== 'install_next_root') return arranged;
    // From here on it may be gone: a car, and then its turn, come first.
    return heldBack(run, facts, now) ?? arranged;
  }
  const { progress } = arranged;
  // It had the root already, or has shown that it comes back with it.
  if (facts.root.state === 'proven' || progress.tested === true) return done(arranged, now);
  // It lists exactly what it uses, so that is the proof; a restart would drop its chargers (S16).
  if (facts.station.controller) {
    return roots.lists ? done(arranged, now) : fail(arranged, 'not_supported', now);
  }
  return go(
    { ...arranged, progress: { ...progress, nextRootAt: now.toISOString() } },
    'installed',
    now,
  );
}

function heldBack(run: InstallRun, facts: RootInstallFacts, now: Date): InstallDecision | null {
  if (facts.station.charging) {
    const held = hold(run, 'waiting_for_car', WAIT_FOR_CAR_MS, now);
    return held ?? fail(run, 'car_too_long', now);
  }
  return mayChange(run, facts) ? null : stay(run, 'waiting_for_turn', now);
}

/**
 * The station restarts with its new roots. A new connection alone would prove nothing: it may read
 * its roots only at its start, and would else be out of service after its next power loss, or go on
 * with the roots of before when the certificate of the server changes.
 */
function restart(run: InstallRun, facts: RootInstallFacts, now: Date): InstallDecision {
  if (!facts.station.online) return offline(run, now);
  if (cameBack(run.progress.nextRootAt, facts)) return look(run, now);
  const held = heldBack(run, facts, now);
  if (held != null) return held;
  if (run.tries >= MAX_TRIES) return fail(run, 'restart_ignored', now);
  return {
    ...send(run, 'restart_for_root', now),
    next: 'returning',
    deadlineAt: later(now, NOT_BACK_AFTER_MS),
    restartSentAt: now,
    marks: { closedAt: now.toISOString() },
  };
}

/** It started and connected since. */
function cameBack(since: string | undefined, { station }: RootInstallFacts): boolean {
  const from = dateOf(since);
  const afterIt = (time: Date | null): boolean => from != null && time != null && time > from;
  return afterIt(station.connectedAt) && afterIt(station.startedAt);
}

/** Back: its roots are looked at once more, and what it lost goes to it again. */
const look = (run: InstallRun, now: Date): InstallDecision =>
  go({ ...run, progress: { ...run.progress, tested: true } }, 'preparing', now);

function returning(run: InstallRun, facts: RootInstallFacts, now: Date): InstallDecision {
  const { answer, station } = facts;
  if (!station.online) return away(run, now);
  if (answer?.outcome === 'refused' || answer?.outcome === 'not_supported') {
    return fail(run, 'restart_refused', now, { detail: answer.detail });
  }
  const { closedAt } = run.progress;
  if (cameBack(closedAt, facts)) return look(run, now);
  const progress = { ...run.progress };
  delete progress.closedAt;
  const open = { ...run, state: 'installed' as const, stateSince: now, progress };
  // A car came, or the gate had closed: nothing was sent.
  if (answer?.outcome === 'held' || answer?.outcome === 'not_sent') {
    const again = { ...open, tries: Math.max(0, run.tries - 1), restartSentAt: null };
    return { ...stay(again, 'waiting_for_turn', now), deadlineAt: null };
  }
  // The message was lost, or it did not restart: once more.
  if (passed(dateOf(closedAt), RESTART_AGAIN_AFTER_MS, now)) {
    return { ...stay(open, null, now), nextActionAt: now, deadlineAt: null };
  }
  return stay(run, null, now);
}
