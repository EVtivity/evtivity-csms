// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The decisions of a run of a batch "Install Server Root".

import { describe, expect, it } from 'vitest';
import {
  MAX_TRIES,
  NOT_BACK_AFTER_MS,
  RESTART_AGAIN_AFTER_MS,
  WAIT_FOR_CAR_MS,
  WAIT_FOR_CONNECTION_MS,
  WAIT_FOR_RETURN_MS,
  WAIT_FOR_SERVERS_MS,
} from '../certificate-install-step.js';
import type {
  CommandAnswer,
  InstallCommand,
  InstallDecision,
  InstallProgress,
  InstallRun,
} from '../certificate-install-step.js';
import { advanceRootInstall, rootObstacle } from '../root-install-step.js';
import type { RootInstallFacts } from '../root-install-step.js';

const NOW = new Date('2026-12-25T12:00:00Z');
const MIN = 60_000;
const DAY = 86_400_000;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

const SUPPORT = { oneRootOnly: false, maxChainLength: null, listsRoots: true };
const ASKED: InstallProgress = { support: SUPPORT, serverRootFingerprint: 'NOW' };

const run = (over: Partial<InstallRun> = {}): InstallRun => ({
  state: 'preparing',
  tries: 0,
  createdAt: ago(10 * MIN),
  stateSince: ago(MIN),
  deadlineAt: null,
  requestedAt: null,
  restartSentAt: null,
  progress: ASKED,
  ...over,
});

const SERVER = {
  rootFingerprint: 'NOW',
  rootProven: true,
  tlsUrl: null,
  addressProblem: null,
} as const;

interface Changes extends Partial<Omit<RootInstallFacts, 'station'>> {
  station?: Partial<RootInstallFacts['station']>;
}
const facts = ({ station = {}, ...over }: Changes = {}): RootInstallFacts => ({
  station: {
    blocked: false,
    protocol: 'ocpp2.1',
    securityProfile: 2,
    pendingSecurityProfile: null,
    online: true,
    connectedAt: ago(DAY),
    connectedSecurityProfile: 2,
    connectedCertificateId: null,
    connectedWithOurs: false,
    connectedTls: true,
    gatewayRoot: null,
    startedAt: null,
    charging: false,
    nameProblem: null,
    behindController: false,
    controllerNotReady: false,
    member: false,
    controller: false,
    otherController: false,
    ocppInterface: null,
    ...station,
  },
  mayStart: true,
  gate: null,
  authority: null,
  rsaAuthority: false,
  server: { rootFingerprint: 'NOW', rootProven: true, tlsUrl: null, addressProblem: null },
  request: null,
  certificate: null,
  root: { fingerprint: 'NEXT', rootFor: 'server', state: 'not_known', wanted: true },
  answer: null,
  ...over,
});
const answer = (
  command: InstallCommand,
  outcome: CommandAnswer['outcome'],
  more: Partial<CommandAnswer> = {},
): CommandAnswer => ({ command, outcome, detail: null, ...more });
const lists = (server: boolean, next: boolean, gateway = false): CommandAnswer =>
  answer('check_roots', 'accepted', {
    roots: { listed: true, server, authority: false, next, gateway },
  });

const step = (r: InstallRun, f: RootInstallFacts) => {
  const decision = advanceRootInstall(r, f, NOW);
  // It never opens anything that would have to be taken back, and never cuts a car off (S7).
  expect(decision.takeBack).toBe(false);
  // S16: a Local Controller has its chargers behind it.
  if (f.station.controller) expect(decision.send).not.toBe('restart_for_root');
  if (f.station.charging) {
    expect(['restart_for_root', 'install_next_root']).not.toContain(decision.send);
  }
  return decision;
};
const GATEWAY = { connectedTls: false } as const;
const FOR_GATEWAY = {
  root: { fingerprint: 'NEXT', rootFor: 'gateway', state: 'not_known', wanted: true },
} as const;

describe('what keeps a root from a charger', () => {
  it.each<[string, Changes, string | null]>([
    ['a blocked charger', { station: { blocked: true } }, 'blocked'],
    [
      'a member of a Local Controller',
      { station: { behindController: true } },
      'behind_controller',
    ],
    [
      'the server root for a charger behind a gateway',
      { station: GATEWAY },
      'gateway_ends_encryption',
    ],
    [
      'the same while a root of its gateway is proven',
      { station: { ...GATEWAY, gatewayRoot: 'GW' } },
      null,
    ],
    ['a gateway root for one behind it', { station: GATEWAY, ...FOR_GATEWAY }, null],
    ['a gateway root for a direct one', FOR_GATEWAY, 'not_behind_gateway'],
    [
      'a gateway root for one without encryption',
      { station: { securityProfile: 1, connectedTls: false }, ...FOR_GATEWAY },
      'not_behind_gateway',
    ],
    [
      'an unknown root of the server',
      { server: { rootFingerprint: null, rootProven: false, tlsUrl: null, addressProblem: null } },
      'server_root_unknown',
    ],
  ])('%s', (_name, change, reason) => {
    const f = facts(change);
    expect(rootObstacle(f, f.root)).toBe(reason);
    if (reason == null || reason === 'server_root_unknown') return;
    expect(step(run(), f)).toMatchObject({ next: 'failed', send: null, reason });
  });

  it('needs no authority, no web address and no certificate name', () => {
    const f = facts({
      station: { nameProblem: 'host', protocol: 'ocpp2.0.1', securityProfile: 1 },
    });
    expect(rootObstacle(f, f.root)).toBeNull();
  });
});

const SILENT: InstallProgress = { ...ASKED, support: { ...SUPPORT, listsRoots: false } };
const after = (decision: InstallDecision, over: Partial<InstallRun> = {}): InstallRun =>
  run({
    state: decision.next,
    tries: decision.tries,
    restartSentAt: decision.restartSentAt,
    progress: { ...decision.progress, ...decision.marks },
    ...over,
  });

describe('preparing', () => {
  it('asks, then brings the root of the present connection before the new one', () => {
    expect(step(run({ progress: {} }), facts()).send).toBe('check_support');
    expect(step(run(), facts()).send).toBe('check_roots');
    expect(step(run(), facts({ answer: lists(false, false) })).send).toBe('install_server_root');
    const sent = run({ progress: { ...ASKED, serverRootSent: true } });
    expect(step(sent, facts({ answer: lists(true, false) }))).toMatchObject({
      send: 'install_next_root',
      marks: { owesRoot: true },
    });
    expect(step(sent, facts({ answer: lists(false, false) }))).toMatchObject({
      next: 'failed',
      reason: 'server_root_not_kept',
    });
  });

  it('brings the root of the connection first and last to a charger that lists none (S11)', () => {
    const before = step(run({ progress: SILENT }), facts());
    expect(before).toMatchObject({ send: 'install_server_root', marks: {} });
    const has = facts({ answer: answer('install_server_root', 'accepted') });
    const first = step(after(before), has);
    expect(first).toMatchObject({ send: 'install_next_root', marks: { owesRoot: true } });
    const said = facts({ answer: answer('install_next_root', 'accepted') });
    const second = step(after(first), said);
    expect(second.send).toBe('install_server_root');
    const last = facts({ answer: answer('install_server_root', 'accepted') });
    expect(step(after(second), last)).toMatchObject({ next: 'installed', send: null });
  });

  it('refuses a charger behind a gateway that lists no roots', () => {
    const station = { ...GATEWAY, gatewayRoot: 'GW' };
    for (const f of [facts({ station }), facts({ station: GATEWAY, ...FOR_GATEWAY })]) {
      expect(step(run({ progress: SILENT }), f)).toMatchObject({
        next: 'failed',
        send: null,
        reason: 'gateway_root_unseen',
      });
    }
  });

  it('gives a charger behind a gateway the root of its gateway back, not the one of the server', () => {
    const station = { ...GATEWAY, gatewayRoot: 'GW' };
    const first = step(run(), facts({ station, answer: lists(false, false, true) }));
    expect(first).toMatchObject({ send: 'install_next_root', progress: { gatewayRoot: 'GW' } });
    // From here on `rootState` says Not Known: the run remembers which one it was.
    const said = facts({ station: GATEWAY, answer: answer('install_next_root', 'accepted') });
    const asks = step(after(first), said);
    expect(asks.send).toBe('check_roots');
    const lost = facts({ station: GATEWAY, answer: lists(false, true, false) });
    expect(step(after(asks), lost)).toMatchObject({
      send: 'install_gateway_root',
    });
  });

  it.each<[string, Changes, InstallProgress]>([
    ['behind a gateway', { station: GATEWAY, ...FOR_GATEWAY }, ASKED],
    ['that holds one root only', {}, { ...ASKED, support: { ...SUPPORT, oneRootOnly: true } }],
    [
      'of a server that has the new root already',
      { server: { ...SERVER, rootFingerprint: 'NEXT' } },
      { ...ASKED, serverRootFingerprint: 'NEXT' },
    ],
  ])('sends only the new root to a charger %s', (_name, change, progress) => {
    const f = facts({ ...change, answer: lists(false, false) });
    expect(step(run({ progress }), f).send).toBe('install_next_root');
  });

  it('starts over with the present root when the server certificate changed meanwhile', () => {
    const sent = run({ progress: { ...ASKED, serverRootSent: true } });
    const f = facts({
      server: { ...SERVER, rootFingerprint: 'OTHER' },
      answer: lists(false, false),
    });
    expect(step(sent, f).send).toBe('install_server_root');
  });

  it.each<[CommandAnswer, InstallProgress, string]>([
    [answer('check_support', 'not_supported'), {}, 'not_supported'],
    [answer('install_server_root', 'refused'), ASKED, 'server_root_refused'],
    [answer('install_next_root', 'refused'), ASKED, 'next_root_refused'],
    [
      answer('install_next_root', 'refused'),
      { ...ASKED, support: { ...SUPPORT, oneRootOnly: true } },
      'one_root_only',
    ],
    [lists(true, false), { ...ASKED, nextRootSent: true }, 'next_root_not_kept'],
  ])('ends with nothing changed after %o', (given, progress, reason) => {
    expect(step(run({ tries: 1, progress }), facts({ answer: given }))).toMatchObject({
      next: 'failed',
      reason,
    });
  });

  it('gives a charger that keeps only the newest root the present one back, whatever happens', () => {
    const both = { ...ASKED, serverRootSent: true, nextRootSent: true, owesRoot: true } as const;
    // Blocked, or its server changes meanwhile: the root comes first.
    for (const change of [{}, { station: { blocked: true } }] as Changes[]) {
      const back = step(run({ progress: both }), facts({ ...change, answer: lists(false, true) }));
      expect(back).toMatchObject({ next: 'preparing', send: 'install_server_root' });
      const said = facts({ ...change, answer: answer('install_server_root', 'accepted') });
      const asks = step(after(back), said);
      expect(asks.send).toBe('check_roots');
      const end = facts({ ...change, answer: lists(true, false) });
      expect(step(after(asks), end)).toMatchObject({ next: 'failed', reason: 'newest_root_only' });
    }
  });

  it('sends no root that was removed or whose batch was cancelled, and still gives one back', () => {
    const root = {
      fingerprint: 'NEXT',
      rootFor: 'server',
      state: 'not_known',
      wanted: false,
    } as const;
    expect(step(run(), facts({ root, answer: lists(true, false) }))).toMatchObject({
      next: 'failed',
      send: null,
      reason: 'root_withdrawn',
    });
    // Nothing at all goes out for it, not even a question.
    expect(step(run({ progress: {} }), facts({ root }))).toMatchObject({
      next: 'failed',
      send: null,
    });
    // The command may have reached the charger, although its answer never came.
    const owes = run({ progress: { ...ASKED, owesRoot: true } });
    const lost = facts({ root, answer: lists(false, false) });
    expect(step(owes, lost).send).toBe('install_server_root');
    const back = facts({ root, answer: lists(true, false) });
    expect(step(owes, back)).toMatchObject({ next: 'failed', reason: 'root_withdrawn' });
    // Once it is there, the charger has to be seen back with it.
    const sent = run({ progress: { ...ASKED, nextRootSent: true } });
    expect(step(sent, facts({ root, answer: lists(true, true) })).next).toBe('installed');
  });

  it('installs nothing while nobody knows how the charger connects', () => {
    const unknown = { connectedTls: null };
    for (const f of [facts({ station: unknown }), facts({ station: unknown, ...FOR_GATEWAY })]) {
      expect(rootObstacle(f, f.root)).toBeNull();
      expect(step(run(), f)).toMatchObject({ send: null, reason: 'waiting_for_connection' });
    }
  });

  it('counts a root without an answer as sent, and asks', () => {
    const f = facts({ answer: answer('install_next_root', 'no_answer') });
    const tried = { ...ASKED, owesRoot: true } as const;
    const waits = step(run({ tries: MAX_TRIES - 1, progress: tried }), f);
    expect(waits).toMatchObject({ next: 'preparing', send: null });
    expect(step(run({ tries: MAX_TRIES, progress: tried }), f)).toMatchObject({
      send: 'check_roots',
      progress: { nextRootSent: true, owesRoot: true },
    });
  });

  it('takes no root before the car has left and its turn has come (S7, S8)', () => {
    const f = facts({ answer: lists(true, false) });
    expect(step(run(), { ...f, gate: 'too_many_changing' })).toMatchObject({
      send: null,
      reason: 'waiting_for_turn',
    });
    const car = step(run(), facts({ ...f, station: { charging: true } }));
    expect(car).toMatchObject({ send: null, reason: 'waiting_for_car' });
    expect(car.marks).toEqual({});
    // Once it owes a root, neither of them counts.
    const owes = run({ progress: { ...ASKED, nextRootSent: true, owesRoot: true } });
    const lost = facts({
      gate: 'charger_lost',
      station: { charging: true },
      answer: lists(false, true),
    });
    expect(step(owes, lost).send).toBe('install_server_root');
  });

  it('waits a day while the OCPP servers show different roots, 30 for its connection', () => {
    const unknown = facts({ server: { ...SERVER, rootFingerprint: null, rootProven: false } });
    expect(step(run(), unknown).reason).toBe('waiting_for_servers');
    const since = ago(WAIT_FOR_SERVERS_MS).toISOString();
    const long = run({ progress: { ...ASKED, waitingSince: { waiting_for_servers: since } } });
    expect(step(long, unknown).reason).toBe('server_root_unknown');
    const offline = facts({ station: { online: false } });
    expect(step(run(), offline).reason).toBe('waiting_for_connection');
    const old = run({ state: 'queued', createdAt: ago(WAIT_FOR_CONNECTION_MS) });
    expect(step(old, offline).reason).toBe('offline_too_long');
  });

  it('proves a root by a restart, and is done at once where it is proven already', () => {
    const f = facts({ answer: lists(true, true) });
    const sent = run({ progress: { ...ASKED, nextRootSent: true } });
    expect(step(sent, f)).toMatchObject({
      next: 'installed',
      progress: { nextRootAt: NOW.toISOString() },
    });
    // It lists the root, and may still go on with the ones of before.
    expect(step(run(), f).next).toBe('installed');
    const proven = {
      fingerprint: 'NEXT',
      rootFor: 'server',
      state: 'proven',
      wanted: true,
    } as const;
    expect(step(run(), facts({ ...f, root: proven })).next).toBe('done');
  });
});

describe('the proof', () => {
  const installed = run({
    state: 'installed',
    progress: { ...ASKED, nextRootSent: true, nextRootAt: ago(MIN).toISOString() },
  });

  it('restarts the charger once it is idle', () => {
    expect(step(installed, facts())).toMatchObject({
      next: 'returning',
      send: 'restart_for_root',
      restartSentAt: NOW,
      marks: { closedAt: NOW.toISOString() },
    });
  });

  it('waits for the car and its turn (S7, S8)', () => {
    expect(step(installed, facts({ gate: 'charger_lost' }))).toMatchObject({
      send: null,
      reason: 'waiting_for_turn',
    });
    expect(step(installed, facts({ station: { charging: true } }))).toMatchObject({
      send: null,
      reason: 'waiting_for_car',
    });
    const waitingSince = { waiting_for_car: ago(WAIT_FOR_CAR_MS).toISOString() };
    const long = { ...installed, progress: { ...installed.progress, waitingSince } };
    expect(step(long, facts({ station: { charging: true } })).reason).toBe('car_too_long');
  });

  const back = { connectedAt: ago(1000) };
  const started = { ...back, startedAt: ago(500) };

  it('counts a charger that started by itself, never a new connection alone', () => {
    const looks = { next: 'preparing', nextActionAt: NOW, progress: { tested: true } };
    expect(step(installed, facts({ station: back })).send).toBe('restart_for_root');
    expect(step(installed, facts({ station: started }))).toMatchObject(looks);
    expect(step(installed, facts({ station: { online: false } }))).toMatchObject({
      next: 'installed',
      reason: 'waiting_for_connection',
    });
  });

  const told = (ms: number, over: Partial<InstallRun> = {}): InstallRun =>
    run({
      state: 'returning',
      tries: 1,
      ...over,
      progress: {
        ...installed.progress,
        changing: ago(ms).toISOString(),
        closedAt: ago(ms).toISOString(),
        ...over.progress,
      },
    });

  it('looks at its roots once more when it is back, also after it was missing', () => {
    const f = facts({ station: started });
    for (const r of [told(MIN), told(DAY, { state: 'not_back', stateSince: ago(DAY) })]) {
      const looked = step(r, f);
      expect(looked).toMatchObject({ next: 'preparing', progress: { tested: true } });
      expect(step(after(looked), facts({ station: back, answer: lists(true, true) })).next).toBe(
        'done',
      );
    }
    // A store that does not survive a start.
    const lost = facts({ station: back, answer: lists(true, false) });
    const tested = run({ progress: { ...installed.progress, tested: true } });
    expect(step(tested, lost)).toMatchObject({ next: 'failed', reason: 'next_root_not_kept' });
    // It came back by the root of the server, so it has that one, listed or not; else it gets it.
    const unlisted = facts({ station: started, answer: lists(false, true) });
    expect(step(tested, unlisted).next).toBe('done');
    const server = { ...SERVER, rootProven: false };
    expect(step(tested, { ...unlisted, server }).send).toBe('install_server_root');
  });

  it('is not content with a new connection', () => {
    expect(step(told(MIN), facts({ station: back }))).toMatchObject({
      next: 'returning',
      send: null,
    });
  });

  it('ends when the charger refuses to restart, or does not in three tries', () => {
    const said = facts({ answer: answer('restart_for_root', 'refused') });
    expect(step(told(0, { restartSentAt: NOW }), said)).toMatchObject({
      next: 'failed',
      reason: 'restart_refused',
    });
    expect(step({ ...installed, tries: MAX_TRIES }, facts()).reason).toBe('restart_ignored');
  });

  it('says that it is not back after 15 minutes, and gives up after 7 days', () => {
    const gone = facts({ station: { online: false } });
    const away = (ms: number) => told(ms, { progress: { awaySince: ago(ms).toISOString() } });
    expect(step(away(MIN), gone).next).toBe('returning');
    expect(step(away(NOT_BACK_AFTER_MS), gone)).toMatchObject({
      next: 'not_back',
      reason: 'not_back',
    });
    const long = told(8 * DAY, { state: 'not_back', stateSince: ago(WAIT_FOR_RETURN_MS) });
    expect(step(long, gone)).toMatchObject({ next: 'failed', reason: 'not_back' });
  });

  it('sends it again when the message was lost', () => {
    expect(step(told(MIN), facts())).toMatchObject({ next: 'returning', send: null });
    const again = step(told(RESTART_AGAIN_AFTER_MS), facts());
    expect(again).toMatchObject({ next: 'installed', send: null, nextActionAt: NOW, tries: 1 });
    expect(step({ ...installed, tries: 1 }, facts())).toMatchObject({
      send: 'restart_for_root',
      tries: 2,
    });
  });

  it.each(['held', 'not_sent'] as const)('goes back to waiting when it was %s', (outcome) => {
    const f = facts({ answer: answer('restart_for_root', outcome) });
    const decision = step(told(0, { restartSentAt: NOW }), f);
    expect(decision).toMatchObject({
      next: 'installed',
      send: null,
      tries: 0,
      restartSentAt: null,
    });
    expect(decision.progress).not.toHaveProperty('closedAt');
  });
});

describe('a Local Controller', () => {
  const controller = { controller: true };

  it('is done with the root on its list, without a start (S16)', () => {
    const asked = run({ progress: { ...ASKED, nextRootSent: true } });
    const f = facts({ station: controller, answer: lists(true, true) });
    expect(step(asked, f)).toMatchObject({ next: 'done', send: null });
    // A charger has to start with it first.
    expect(step(asked, facts({ answer: lists(true, true) }))).not.toMatchObject({ next: 'done' });
  });

  it('gets no root when the CSMS cannot speak for it, nor does a charger behind one', () => {
    expect(
      rootObstacle(facts({ station: { ...controller, otherController: true } }), {
        rootFor: 'server',
      }),
    ).toBe('other_controller');
    expect(rootObstacle(facts({ station: { member: true } }), { rootFor: 'server' })).toBe(
      'behind_controller',
    );
  });
});
