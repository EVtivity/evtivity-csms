// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The decisions of a certificate installation, one per row of the failure model and per safety
// rule. The same rules with real chargers: worker integration certificate-install.

import { describe, expect, it } from 'vitest';
import {
  NOT_BACK_AFTER_MS,
  RENEWAL_RECONNECT_MS,
  LONG_POLL_MS,
  RESTART_AGAIN_AFTER_MS,
  MAX_TRIES,
  MAX_RUN_MS,
  POLL_MS,
  RECONNECT_WAIT_MS,
  REFUSAL_WAIT_MS,
  REQUEST_WAIT_MS,
  RETRY_WAIT_MS,
  WAIT_FOR_CAR_MS,
  WAIT_FOR_CAR_SWITCHED_MS,
  WAIT_FOR_CONNECTION_MS,
  WAIT_FOR_RETURN_MS,
  WAIT_FOR_SERVERS_MS,
  WAIT_FOR_SERVERS_SWITCHED_MS,
  WAIT_FOR_SIGNATURE_MS,
  advanceInstall,
  cancellable,
  onRevocation,
  signedInWith,
  startObstacle,
} from '../certificate-install-step.js';
import type {
  CommandAnswer,
  InstallCommand,
  InstallDecision,
  InstallFacts,
  InstallProgress,
  InstallRun,
} from '../certificate-install-step.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const MIN = 60_000;
const DAY = 86_400_000;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const ahead = (ms: number): Date => new Date(NOW.getTime() + ms);

const SUPPORT = { oneRootOnly: false, maxChainLength: 10_000, listsRoots: true };
/** Asked and organized; the roots are open. */
const ASKED: InstallProgress = {
  authorityId: 'cca_1',
  serverRootFingerprint: 'SR',
  support: SUPPORT,
  organization: true,
};
const PREPARED: InstallProgress = {
  ...ASKED,
  serverRoot: 'listed',
  authorityRoot: 'listed',
};
/** The charger accepted the switch and one restart. */
const SWITCHED: InstallProgress = {
  prioritySent: true,
  restarts: 1,
  restartAccepted: true,
  ...PREPARED,
  switchSentAt: ago(MIN).toISOString(),
  switched: true,
};

function run(over: Partial<InstallRun> = {}): InstallRun {
  return {
    state: 'preparing',
    tries: 0,
    createdAt: ago(10 * MIN),
    stateSince: ago(MIN),
    deadlineAt: null,
    requestedAt: null,
    restartSentAt: null,
    progress: {},
    ...over,
  };
}

const AUTHORITY = { id: 'cca_1', trustedEverywhere: true, signsByHand: false, rsaOnly: false };
const BY_HAND = { ...AUTHORITY, signsByHand: true };
const REQUEST = { refusal: null, rejected: false, pending: true };

interface FactChanges extends Partial<Omit<InstallFacts, 'station'>> {
  station?: Partial<InstallFacts['station']>;
}

function facts({ station = {}, ...over }: FactChanges = {}): InstallFacts {
  return {
    station: {
      blocked: false,
      protocol: 'ocpp2.1',
      securityProfile: 1,
      pendingSecurityProfile: null,
      online: true,
      connectedAt: ago(DAY),
      connectedSecurityProfile: 1,
      connectedCertificateId: null,
      connectedWithOurs: false,
      connectedTls: false,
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
    authority: AUTHORITY,
    rsaAuthority: false,
    server: {
      rootFingerprint: 'SR',
      rootProven: true,
      tlsUrl: 'wss://ocpp.example.com',
      addressProblem: null,
    },
    request: null,
    certificate: null,
    answer: null,
    ...over,
  };
}

/** An OCPP 1.6 charger that can get a certificate: it knows the address for TLS. */
const ON_16 = {
  protocol: 'ocpp1.6',
  securityProfile: 2,
  connectedSecurityProfile: 2,
  connectedTls: true,
} as const;

const answer = (
  command: InstallCommand,
  outcome: CommandAnswer['outcome'],
  more: Partial<CommandAnswer> = {},
): CommandAnswer => ({ command, outcome, detail: null, ...more });

const CERTIFICATE = {
  id: 7,
  status: 'active' as const,
  sent: true,
  forRsaKey: false,
  sentAt: ago(MIN),
  confirmed: false,
  refused: false,
  refusedReason: null,
  used: false,
  discarded: false,
  trustedEverywhere: true,
};
const CONFIRMED = { ...CERTIFICATE, confirmed: true };

/** The decision; every one is checked against what holds in every state. */
function step(r: InstallRun, f: InstallFacts): InstallDecision {
  const decision = advanceInstall(r, f, NOW);
  const final = ['done', 'failed', 'cancelled'].includes(decision.next);
  expect(decision.nextActionAt == null, 'a final run has no next action, an open one has').toBe(
    final,
  );
  if (final) expect(decision.send).toBeNull();
  if (decision.next !== 'failed') expect(decision.takeBack).toBe(false);
  if (decision.next === 'failed') expect(decision.reason).not.toBeNull();
  // S16: its chargers are behind it.
  if (f.station.controller) expect(decision.send).not.toBe('restart');
  // S7: nothing that interrupts a charging car goes out while one charges.
  if (f.station.charging) {
    expect(['switch_profile', 'restart', 'close_connection']).not.toContain(decision.send);
    if (f.station.securityProfile === 3 && f.certificate?.sent === false) {
      expect(decision.send).not.toBe('send_certificate');
    }
  }
  return decision;
}

describe('queued', () => {
  const queued = run({ state: 'queued' });

  it('starts when the charger is online and its group may start', () => {
    expect(step(queued, facts())).toMatchObject({ next: 'preparing', send: null });
  });

  it.each([
    ['an offline charger', { station: { online: false } }, 'waiting_for_connection'],
    ['a charger of a later group', { mayStart: false }, 'waiting_for_group'],
  ])('waits: %s', (_name, change, reason) => {
    expect(step(queued, facts(change))).toMatchObject({ next: 'queued', reason });
  });

  it('gives up on a charger that was offline for 30 days', () => {
    const old = run({ state: 'queued', createdAt: ago(WAIT_FOR_CONNECTION_MS + 1) });
    expect(step(old, facts({ station: { online: false } }))).toMatchObject({
      next: 'failed',
      reason: 'offline_too_long',
    });
    expect(step(old, facts()).next).toBe('preparing');
  });
});

describe('preparing: what stops a run before anything is sent', () => {
  it('starts on OCPP 1.6 with encryption, and on 2.x also without', () => {
    expect(startObstacle(facts({ station: ON_16 }))).toBeNull();
    expect(startObstacle(facts())).toBeNull();
    // Its pending change is the first thing to end.
    const pending = { ...ON_16, securityProfile: 1, pendingSecurityProfile: 2 };
    expect(startObstacle(facts({ station: pending }))).toBe('profile_change_pending');
  });

  it.each<[string, FactChanges, string]>([
    ['a blocked charger', { station: { blocked: true } }, 'blocked'],
    ['no security', { station: { securityProfile: 0 } }, 'no_credentials'],
    [
      'a member of a Local Controller',
      { station: { behindController: true } },
      'behind_controller',
    ],
    [
      'a charger whose Local Controller cannot carry it on profile 3',
      { station: { member: true, controllerNotReady: true } },
      'controller_not_ready',
    ],
    [
      'a Local Controller of another maker',
      { station: { controller: true, otherController: true } },
      'other_controller',
    ],
    ['a name that looks like an address', { station: { nameProblem: 'x' } }, 'name_not_allowed'],
    ['no authority', { authority: null }, 'no_authority'],
    [
      'a change to another security profile the charger was told already',
      { station: { pendingSecurityProfile: 2 } },
      'profile_change_pending',
    ],
    [
      'OCPP 2.0.1 without a network interface',
      { station: { protocol: 'ocpp2.0.1' } },
      'interface_required',
    ],
    [
      'something that ends the encryption of the charger before the OCPP server',
      { station: { securityProfile: 2, connectedTls: false } },
      'gateway_ends_encryption',
    ],
    [
      'no TLS address',
      { server: { rootFingerprint: 'SR', rootProven: true, tlsUrl: null, addressProblem: null } },
      'tls_address_missing',
    ],
    [
      'OCPP 1.6 without encryption: the CSMS cannot give it another address',
      { station: { protocol: 'ocpp1.6' } },
      'address_not_encrypted',
    ],
  ])('%s', (_name, change, reason) => {
    expect(step(run(), facts(change))).toMatchObject({ next: 'failed', send: null, reason });
  });

  it('lets a charger behind a gateway through once it came back with a root of the CSMS (S2)', () => {
    const station = { securityProfile: 2, connectedTls: false, gatewayRoot: 'GW' };
    expect(startObstacle(facts({ station }))).toBeNull();
    // It keeps the address of the gateway, where a client certificate reaches nobody.
    expect(startObstacle(facts({ station: { ...station, protocol: 'ocpp1.6' } }))).toBe(
      'gateway_ends_encryption',
    );
    // Both roots go to it, the one of the server first, while the one of the gateway is listed.
    const roots = { listed: true, server: false, authority: false, gateway: true };
    const f = facts({ station, answer: answer('check_roots', 'accepted', { roots }) });
    expect(step(run({ progress: ASKED }), f)).toMatchObject({
      send: 'install_server_root',
      progress: { gatewayRoot: 'GW' },
      marks: { owesRoot: true },
    });
    // One that lists none could lose it unseen.
    const silent = { ...ASKED, support: { ...SUPPORT, listsRoots: false } };
    expect(step(run({ progress: silent }), facts({ station }))).toMatchObject({
      next: 'failed',
      reason: 'gateway_root_unseen',
    });
  });

  it('asks a charger on profile 3 for neither an interface nor an address', () => {
    const f = facts({
      station: { protocol: 'ocpp2.0.1', securityProfile: 3, connectedTls: true },
      server: { rootFingerprint: 'SR', rootProven: true, tlsUrl: null, addressProblem: null },
    });
    expect(step(run(), f)).toMatchObject({ next: 'preparing', send: 'check_support' });
  });

  it('waits while an OCPP server process does not trust the authority (S1)', () => {
    const f = facts({ authority: { ...AUTHORITY, trustedEverywhere: false } });
    expect(step(run(), f)).toMatchObject({
      next: 'preparing',
      send: null,
      reason: 'waiting_for_servers',
      nextActionAt: ahead(LONG_POLL_MS),
    });
  });
});

describe('the web address of the chargers does not lead to the OCPP server', () => {
  const server = {
    rootFingerprint: 'SR',
    rootProven: true,
    tlsUrl: 'wss://ocpp.example.com',
    addressProblem: 'address_ends_encryption' as const,
  };

  it.each([1, 2])('refuses every start on profile %i, and an open run waits', (securityProfile) => {
    const f = facts({ station: { securityProfile, connectedTls: securityProfile === 2 }, server });
    expect(startObstacle(f)).toBe('address_ends_encryption');
    expect(step(run(), f)).toMatchObject({
      next: 'preparing',
      send: null,
      reason: 'waiting_for_servers',
    });
    const waiting = { waitingSince: { waiting_for_servers: ago(DAY).toISOString() } };
    expect(step(run({ progress: waiting }), f)).toMatchObject({
      next: 'failed',
      reason: 'address_ends_encryption',
    });
  });

  it('never sends the switch meanwhile', () => {
    const ready = run({ state: 'installed', progress: PREPARED, stateSince: ago(DAY) });
    const f = facts({ certificate: CONFIRMED, server });
    expect(step(ready, f)).toMatchObject({ next: 'installed', reason: 'waiting_for_servers' });
  });

  it('renews a charger on profile 3, which keeps its address', () => {
    const f = facts({ station: { securityProfile: 3, connectedTls: true }, server });
    expect(startObstacle(f)).toBeNull();
    expect(step(run(), f)).toMatchObject({ send: 'check_support' });
  });
});

describe('the gate before a charger is told to change', () => {
  const CLOSED = { gate: 'charger_lost' as const };
  const held = (send: null) => ({ send, reason: 'waiting_for_turn' });

  it('holds the switch, also when the worker looked before and the gate closed meanwhile', () => {
    const ready = run({ state: 'installed', progress: PREPARED, stateSince: ago(DAY) });
    const f = facts({ ...CLOSED, certificate: CONFIRMED });
    expect(step(ready, f)).toMatchObject({ next: 'installed', ...held(null) });
    expect(step(ready, { ...f, gate: null })).toMatchObject({ send: 'switch_profile' });
    const asked = run({
      state: 'switching',
      tries: 1,
      progress: { ...PREPARED, switchSentAt: NOW.toISOString() },
    });
    expect(step(asked, { ...f, answer: answer('switch_profile', 'held') })).toMatchObject({
      next: 'switching',
      tries: 0,
      ...held(null),
    });
    expect(step(asked, f)).toMatchObject(held(null));
  });

  it('holds a renewal before anything goes to the charger, which reconnects by itself', () => {
    const f = facts({ ...CLOSED, station: { securityProfile: 3, connectedTls: true } });
    expect(step(run(), f)).toMatchObject({ next: 'preparing', ...held(null) });
    const last = run({ state: 'requested', progress: { ...PREPARED, authorityId: 'cca_1' } });
    expect(step(last, f)).toMatchObject({ next: 'requested', ...held(null) });
    // An installation is prepared meanwhile: that takes no charger out of service.
    expect(step(run(), facts(CLOSED))).toMatchObject({ send: 'check_support' });
  });

  describe('a renewal and a car (S8)', () => {
    const CAR = { securityProfile: 3, connectedTls: true, charging: true };
    const FREE = { ...CAR, charging: false };
    const waiting = { send: null, reason: 'waiting_for_car' };

    it('waits for the car before it asks for its place or sends anything', () => {
      for (const gate of [null, 'charger_lost'] as const) {
        const f = facts({ gate, station: CAR });
        expect(step(run(), f)).toMatchObject({ next: 'preparing', ...waiting });
        const last = run({ state: 'requested', progress: { ...PREPARED, authorityId: 'cca_1' } });
        expect(step(last, f)).toMatchObject({ next: 'requested', ...waiting });
      }
      // An installation is prepared beside a car: only its switch interrupts it.
      expect(step(run(), facts({ station: { charging: true } }))).toMatchObject({
        send: 'check_support',
      });
    });

    it('gives its place back when a car plugs in, and takes a new one before the connection closes', () => {
      const held = { ...PREPARED, changing: ago(MIN).toISOString() };
      const returning = run({ state: 'returning', deadlineAt: ago(1), progress: held });
      const withCar = step(returning, facts({ certificate: CONFIRMED, station: CAR }));
      expect(withCar).toMatchObject({ ...waiting, progress: { released: NOW.toISOString() } });
      const released = run({ ...returning, progress: withCar.progress });
      const f = facts({ certificate: CONFIRMED, station: FREE });
      expect(step(released, { ...f, ...CLOSED })).toMatchObject({
        send: null,
        reason: 'waiting_for_turn',
      });
      expect(step(released, f)).toMatchObject({ send: 'close_connection' });
      // One that holds its place goes on, whatever became of the gate.
      expect(step(returning, { ...f, ...CLOSED })).toMatchObject({ send: 'close_connection' });
    });

    it('asks again when the gate or a car was faster than the close', () => {
      const closed = run({
        state: 'returning',
        progress: { ...PREPARED, closedAt: NOW.toISOString(), changing: NOW.toISOString() },
      });
      for (const outcome of ['held', 'not_sent'] as const) {
        const f = facts({
          certificate: CONFIRMED,
          station: FREE,
          answer: answer('close_connection', outcome),
        });
        const next = step(closed, f);
        expect(next).toMatchObject({ next: 'returning', send: null });
        expect(next.progress.closedAt).toBeUndefined();
      }
    });

    it('gives the place of an installation back as well, between its switch and its restart', () => {
      const progress = {
        ...PREPARED,
        switchSentAt: ago(MIN).toISOString(),
        changing: ago(MIN).toISOString(),
        prioritySent: true as const,
        switched: true as const,
      };
      const f = facts({
        certificate: CONFIRMED,
        station: { pendingSecurityProfile: 3, charging: true },
      });
      const next = step(run({ state: 'switching', progress }), f);
      expect(next).toMatchObject({ ...waiting, progress: { released: NOW.toISOString() } });
      const back = { ...f, station: { ...f.station, charging: false } };
      const after = run({ state: 'switching', progress: next.progress });
      expect(step(after, { ...back, ...CLOSED })).toMatchObject({
        send: null,
        reason: 'waiting_for_turn',
      });
      expect(step(after, back)).toMatchObject({ send: 'restart' });
    });
  });

  it('counts its long limits from the change, however long it waited before', () => {
    const old = { createdAt: ago(59 * DAY), state: 'requested' as const };
    const f = facts({ station: { securityProfile: 3, online: false, connectedTls: true } });
    const since = (days: number) => ({ ...PREPARED, changing: ago(days * DAY).toISOString() });
    expect(step(run({ ...old, progress: since(1) }), f)).toMatchObject({ next: 'requested' });
    expect(step(run({ ...old, progress: since(31) }), f)).toMatchObject({
      next: 'failed',
      reason: 'offline_too_long',
    });
    const online = facts({ station: { securityProfile: 3, connectedTls: true } });
    const older = { ...old, createdAt: ago(100 * DAY) };
    expect(step(run({ ...older, progress: since(2) }), online).next).not.toBe('failed');
    expect(step(run({ ...older, progress: since(61) }), online)).toMatchObject({
      reason: 'took_too_long',
    });
  });

  it('lets one that was told finish, and nobody cancels it out of sight', () => {
    const changing = { ...PREPARED, changing: ago(MIN).toISOString() };
    const f = facts({ ...CLOSED, certificate: CONFIRMED });
    expect(
      step(run({ state: 'switching', progress: { ...changing, prioritySent: true } }), {
        ...f,
        station: { ...f.station, pendingSecurityProfile: 3 },
      }),
    ).toMatchObject({ send: 'switch_profile' });
    expect(cancellable({ state: 'requested', progress: changing })).toBe(false);
    expect(cancellable({ state: 'requested', progress: PREPARED })).toBe(true);
  });
});

describe('preparing: the steps', () => {
  it('asks for support, sets the organization, checks the roots, in this order', () => {
    expect(step(run(), facts()).send).toBe('check_support');
    const supported = run({ progress: { support: SUPPORT } });
    expect(step(supported, facts()).send).toBe('set_organization');
    expect(step(run({ progress: ASKED }), facts()).send).toBe('check_roots');
  });

  it('ends on a charger that cannot take a certificate', () => {
    const f = facts({ answer: answer('check_support', 'not_supported', { detail: 'x' }) });
    expect(step(run({ tries: 1 }), f)).toMatchObject({
      next: 'failed',
      reason: 'not_supported',
      detail: 'x',
    });
  });

  it('goes on when the charger does not take the organization name', () => {
    const f = facts({ answer: answer('set_organization', 'refused') });
    expect(step(run({ tries: 1, progress: { support: SUPPORT } }), f)).toMatchObject({
      send: 'check_roots',
      progress: { organization: true },
    });
  });

  const roots = (server: boolean, authority: boolean) =>
    answer('check_roots', 'accepted', { roots: { listed: true, server, authority } });

  it('installs the roots the charger does not list, the root of the server first', () => {
    const first = step(run({ tries: 1, progress: ASKED }), facts({ answer: roots(false, false) }));
    expect(first).toMatchObject({ next: 'preparing', send: 'install_server_root' });
    const second = step(
      run({ tries: 1, progress: { ...ASKED, serverRoot: 'listed' } }),
      facts({ answer: roots(true, false) }),
    );
    expect(second).toMatchObject({ next: 'preparing', send: 'install_authority_root' });
  });

  it('checks the list again after an accepted root', () => {
    const f = facts({ answer: answer('install_server_root', 'accepted') });
    expect(step(run({ tries: 1, progress: ASKED }), f)).toMatchObject({
      send: 'check_roots',
      progress: { serverRootSent: true },
    });
  });

  it('counts on the answer of a charger that does not list its roots', () => {
    const silent: InstallProgress = {
      ...ASKED,
      serverRootSent: true,
      authorityRootSent: true,
    };
    const f = facts({
      answer: answer('check_roots', 'accepted', {
        roots: { listed: false, server: false, authority: false },
      }),
    });
    expect(step(run({ tries: 1, progress: silent }), f)).toMatchObject({
      next: 'requested',
      send: 'request_certificate',
      progress: { serverRoot: 'accepted', authorityRoot: 'accepted' },
    });
  });

  it('ends when the charger accepts a root and does not list it afterwards', () => {
    const f = facts({ answer: roots(false, true) });
    const sent: InstallProgress = { ...ASKED, serverRootSent: true };
    expect(step(run({ tries: 1, progress: sent }), f)).toMatchObject({
      next: 'failed',
      reason: 'server_root_not_kept',
    });
  });

  // The first root the CSMS installs may replace the built-in ones the charger trusted so far.
  it('installs the server root before the authority on a charger that trusts it already', () => {
    const f = facts({ station: { connectedTls: true }, answer: roots(false, false) });
    expect(step(run({ tries: 1, progress: ASKED }), f)).toMatchObject({
      next: 'preparing',
      send: 'install_server_root',
    });
  });

  it('never installs the authority alone when nobody knows the root of the server', () => {
    const f = facts({
      station: { connectedTls: true, securityProfile: 2 },
      server: { rootFingerprint: null, rootProven: false, tlsUrl: null, addressProblem: null },
      answer: roots(false, false),
    });
    const progress = { ...ASKED, serverRootFingerprint: null };
    expect(step(run({ tries: 1, progress }), f)).toMatchObject({
      next: 'failed',
      reason: 'server_root_unknown',
    });
  });

  it.each([
    ['the authority is there already', ASKED, true],
    [
      'the charger allows one root only',
      { ...ASKED, support: { oneRootOnly: true, maxChainLength: null, listsRoots: true } },
      false,
    ],
  ])('takes the connection over TLS as proof of the server root: %s', (_name, asked, listed) => {
    const f = facts({
      station: { connectedTls: true, securityProfile: 2 },
      server: { rootFingerprint: null, rootProven: false, tlsUrl: null, addressProblem: null },
      answer: roots(false, listed),
    });
    const progress = { ...asked, serverRootFingerprint: null };
    expect(step(run({ tries: 1, progress }), f)).toMatchObject({
      next: 'requested',
      progress: { serverRoot: 'connection' },
    });
  });

  it.each([
    [2, true, 'server_root_unknown'],
    [3, true, null],
    [3, null, 'server_root_unknown'],
  ] as const)(
    'says before the start that the root of the server is missing: profile %i, over TLS %s',
    (securityProfile, connectedTls, problem) => {
      const f = facts({
        station: { securityProfile, connectedTls },
        server: {
          rootFingerprint: null,
          rootProven: false,
          tlsUrl: 'wss://x',
          addressProblem: null,
        },
      });
      expect(startObstacle(f)).toBe(problem);
    },
  );

  // The start allows this renewal, so the run may not end on it either.
  it('renews without the new authority when nobody knows the root of the server', () => {
    const f = facts({
      station: { connectedTls: true, securityProfile: 3 },
      server: { rootFingerprint: null, rootProven: false, tlsUrl: null, addressProblem: null },
      answer: roots(false, false),
    });
    const progress = { ...ASKED, serverRootFingerprint: null };
    expect(startObstacle(f)).toBeNull();
    expect(step(run({ tries: 1, progress }), f)).toMatchObject({
      next: 'requested',
      send: 'request_certificate',
      progress: { serverRoot: 'connection', authorityRoot: 'server_root_unknown' },
    });
    const refused = run({
      state: 'signed',
      progress: { ...progress, authorityRoot: 'server_root_unknown' },
    });
    const certificate = { ...CERTIFICATE, status: 'revoked' as const, refused: true };
    expect(step(refused, { ...f, answer: null, certificate })).toMatchObject({
      next: 'failed',
      reason: 'server_root_unknown',
    });
  });

  it('ends when nobody knows the root of the server and the charger did not prove it', () => {
    const f = facts({
      server: { rootFingerprint: null, rootProven: false, tlsUrl: 'wss://x', addressProblem: null },
      answer: roots(false, true),
    });
    const progress = { ...ASKED, serverRootFingerprint: null };
    expect(step(run({ tries: 1, progress }), f)).toMatchObject({
      next: 'failed',
      reason: 'server_root_unknown',
    });
  });

  it.each([
    ['install_server_root', 'server_root_refused'],
    ['install_authority_root', 'authority_root_refused'],
  ] as const)('ends when the charger refuses: %s', (command, reason) => {
    const f = facts({ answer: answer(command, 'refused', { detail: 'full' }) });
    expect(step(run({ tries: 1, progress: ASKED }), f)).toMatchObject({
      next: 'failed',
      reason,
      detail: 'full',
    });
  });

  it('never installs the authority on a charger that allows one root only', () => {
    const oneRoot = {
      ...ASKED,
      support: { oneRootOnly: true, maxChainLength: null, listsRoots: true },
    };
    const f = facts({ answer: roots(true, false) });
    expect(step(run({ tries: 1, progress: oneRoot }), f)).toMatchObject({
      next: 'requested',
      send: 'request_certificate',
      progress: { authorityRoot: 'one_root_only' },
    });
  });

  it('installs the new root when the authority changed meanwhile', () => {
    const f = facts({ authority: { ...AUTHORITY, id: 'cca_2' } });
    for (const state of ['preparing', 'requested'] as const) {
      const decision = step(run({ state, progress: PREPARED, deadlineAt: ahead(MIN) }), f);
      expect(decision).toMatchObject({ next: 'preparing', send: 'check_roots' });
      expect(decision.progress).not.toHaveProperty('authorityRoot');
    }
  });

  it('sends an unanswered command three times, two minutes apart, then ends', () => {
    const f = facts({ answer: answer('check_support', 'no_answer') });
    expect(step(run({ tries: 1 }), f)).toMatchObject({
      next: 'preparing',
      send: null,
      deadlineAt: ahead(RETRY_WAIT_MS),
    });
    expect(step(run({ tries: 1, deadlineAt: ahead(1) }), facts()).send).toBeNull();
    expect(step(run({ tries: 1, deadlineAt: ago(1) }), facts())).toMatchObject({
      send: 'check_support',
      tries: 2,
    });
    expect(step(run({ tries: 3 }), f)).toMatchObject({ next: 'failed', reason: 'no_answer' });
  });

  it.each(['offline', 'not_sent'] as const)(
    'does not count a try that never went out: %s',
    (outcome) => {
      const f = facts({ answer: answer('check_support', outcome) });
      expect(step(run({ tries: 3 }), f)).toMatchObject({ next: 'preparing', send: null, tries: 2 });
    },
  );

  it('waits for the connection after a power loss', () => {
    expect(step(run({ tries: 1 }), facts({ station: { online: false } }))).toMatchObject({
      next: 'preparing',
      send: null,
      reason: 'waiting_for_connection',
    });
  });
});

describe('requested', () => {
  const requested = run({
    state: 'requested',
    tries: 1,
    requestedAt: ago(MIN),
    progress: PREPARED,
    deadlineAt: ahead(MIN),
  });

  it('waits ten minutes for the request after an accepted trigger', () => {
    const f = facts({ answer: answer('request_certificate', 'accepted') });
    expect(step({ ...requested, deadlineAt: null }, f)).toMatchObject({
      next: 'requested',
      send: null,
      nextActionAt: ahead(POLL_MS),
      deadlineAt: ahead(REQUEST_WAIT_MS),
    });
    expect(step(requested, facts()).send).toBeNull();
  });

  it('asks three times, then ends', () => {
    const late = { ...requested, deadlineAt: ago(1) };
    expect(step(late, facts())).toMatchObject({ send: 'request_certificate', tries: 2 });
    expect(step({ ...late, tries: 3 }, facts())).toMatchObject({
      next: 'failed',
      reason: 'no_request',
    });
  });

  it.each([
    ['refused', 'trigger_refused'],
    ['not_supported', 'not_supported'],
  ] as const)('ends when the charger answers the trigger with %s', (outcome, reason) => {
    const f = facts({ answer: answer('request_certificate', outcome) });
    expect(step(requested, f)).toMatchObject({ next: 'failed', reason });
  });

  it('ends when the authority does not sign the request', () => {
    const f = facts({ request: { ...REQUEST, refusal: 'daily_limit' } });
    expect(step(requested, f)).toMatchObject({
      next: 'failed',
      reason: 'request_refused',
      detail: 'daily_limit',
    });
  });

  it('goes on once the certificate is signed, also when the answer to the trigger was lost', () => {
    const f = facts({
      certificate: CERTIFICATE,
      answer: answer('request_certificate', 'no_answer'),
    });
    expect(step(requested, f)).toMatchObject({
      next: 'signed',
      send: null,
      tries: 1,
      deadlineAt: ahead(RETRY_WAIT_MS),
    });
  });
});

describe('signed', () => {
  const signed = run({ state: 'signed', tries: 1, progress: PREPARED, deadlineAt: ahead(MIN) });
  const late = { ...signed, deadlineAt: ago(1) };

  it('goes on when the charger accepted it', () => {
    expect(step(signed, facts({ certificate: CONFIRMED })).next).toBe('installed');
  });

  it('sends the same certificate again when no answer came, three times in all', () => {
    const f = facts({ certificate: CERTIFICATE });
    expect(step(signed, f).send).toBeNull();
    expect(step(late, f)).toMatchObject({ next: 'signed', send: 'send_certificate', tries: 2 });
    // The charger may hold it: it stays accepted (S3).
    expect(step({ ...late, tries: 3 }, f)).toMatchObject({
      next: 'failed',
      reason: 'no_answer',
      takeBack: false,
    });
  });

  it('asks for a new certificate when the charger refuses the repeat of one', () => {
    const f = (outcome: CommandAnswer['outcome'], id = 7) =>
      facts({
        certificate: { ...CERTIFICATE, id },
        answer: answer('send_certificate', outcome),
      });
    expect(step({ ...late, tries: 2 }, f('accepted')).next).toBe('installed');
    // It may have installed the first one: that proves nothing, and a new request settles it.
    const again = step({ ...late, tries: 2 }, f('refused'));
    expect(again).toMatchObject({
      next: 'requested',
      send: 'request_certificate',
      tries: 1,
      progress: { unclearCertificateId: 7 },
    });
    const asked = { ...late, state: 'requested' as const, progress: again.progress };
    // The unclear one is not taken for the new one, unless the charger uses it.
    expect(step(asked, facts({ certificate: CERTIFICATE })).next).toBe('requested');
    expect(step(asked, facts({ certificate: { ...CERTIFICATE, id: 8 } })).next).toBe('signed');
    // Once only.
    expect(step({ ...late, tries: 3, progress: again.progress }, f('refused', 8))).toMatchObject({
      next: 'signed',
      deadlineAt: ahead(RETRY_WAIT_MS),
    });
  });

  it('waits for the charger that lost its power before it answered', () => {
    const f = facts({ certificate: CERTIFICATE, station: { online: false } });
    expect(step({ ...late, tries: 3 }, f)).toMatchObject({ next: 'signed', send: null });
  });

  it('waits a moment after a refusal: a later request may be on its way', () => {
    // Two triggers (a worker died after the first) make two requests. The charger refuses the
    // certificate of the first, and the one of the second replaces it in the facts.
    const refused = facts({ certificate: { ...CERTIFICATE, status: 'revoked', refused: true } });
    const fresh = { ...signed, stateSince: ago(REFUSAL_WAIT_MS - 1) };
    expect(step(fresh, refused)).toMatchObject({ next: 'signed', send: null });
    const second = facts({ certificate: { ...CONFIRMED, id: 8 } });
    expect(step(fresh, second).next).toBe('installed');
  });

  it('takes a refused certificate back', () => {
    const f = facts({ certificate: { ...CERTIFICATE, refused: true, refusedReason: 'Bad' } });
    expect(step(signed, f)).toMatchObject({
      next: 'failed',
      reason: 'certificate_refused',
      detail: 'Bad',
      takeBack: true,
    });
    const oneRoot = {
      ...signed,
      progress: { ...PREPARED, authorityRoot: 'one_root_only' as const },
    };
    expect(step(oneRoot, f)).toMatchObject({ reason: 'one_root_only', takeBack: true });
  });
});

describe('installed', () => {
  const installed = run({ state: 'installed', progress: PREPARED });

  it('lets the charger reconnect with its new certificate first (A02.FR.08)', () => {
    const fresh = { ...installed, stateSince: ago(RECONNECT_WAIT_MS - 1) };
    expect(step(fresh, facts({ certificate: CONFIRMED }))).toMatchObject({
      next: 'installed',
      send: null,
      reason: null,
    });
    const reconnected = facts({ certificate: CONFIRMED, station: { connectedAt: NOW } });
    expect(step(fresh, reconnected).send).toBe('switch_profile');
  });

  it('switches the profile of a charger without a car', () => {
    expect(step(installed, facts({ certificate: CONFIRMED }))).toMatchObject({
      next: 'switching',
      send: 'switch_profile',
      marks: { switchSentAt: NOW.toISOString() },
    });
  });

  it('ends before the switch when somebody revoked the certificate', () => {
    const revoked = facts({ certificate: { ...CONFIRMED, status: 'revoked' } });
    for (const state of ['signed', 'installed', 'switching'] as const) {
      expect(step({ ...installed, state }, revoked)).toMatchObject({
        next: 'failed',
        reason: 'certificate_revoked',
      });
    }
  });

  it.each<[string, FactChanges, string]>([
    [
      'joined a Local Controller meanwhile',
      { station: { behindController: true } },
      'behind_controller',
    ],
    [
      'lost the address of the TLS listener',
      { server: { rootFingerprint: 'SR', rootProven: true, tlsUrl: null, addressProblem: null } },
      'tls_address_missing',
    ],
  ])('never moves a charger that %s: it takes the certificate back', (_name, change, reason) => {
    const f = facts({ certificate: CONFIRMED, ...change });
    for (const state of ['installed', 'switching'] as const) {
      expect(step({ ...installed, state }, f)).toMatchObject({
        next: 'failed',
        send: null,
        reason,
        takeBack: true,
      });
    }
  });

  it('switches with a certificate the authority before signed: it is still trusted', () => {
    expect(step(installed, facts({ certificate: CONFIRMED, authority: null })).send).toBe(
      'switch_profile',
    );
  });

  it.each<[string, FactChanges, string]>([
    ['a car charges (S7)', { station: { charging: true } }, 'waiting_for_car'],
    ['the charger is offline', { station: { online: false } }, 'waiting_for_connection'],
    [
      'an OCPP server process does not trust the authority that signed (S1)',
      { certificate: { ...CONFIRMED, trustedEverywhere: false } },
      'waiting_for_servers',
    ],
  ])('waits while %s', (_name, change, reason) => {
    expect(step(installed, facts({ certificate: CONFIRMED, ...change }))).toMatchObject({
      next: 'installed',
      send: null,
      reason,
    });
  });

  it('sends a charger on profile 3 nothing: it reconnects by itself', () => {
    const f = facts({ certificate: CONFIRMED, station: { securityProfile: 3, charging: true } });
    expect(step(installed, f)).toMatchObject({
      next: 'returning',
      send: null,
      deadlineAt: ahead(RENEWAL_RECONNECT_MS),
    });
  });
});

describe('switching', () => {
  const sent = { ...PREPARED, switchSentAt: ago(MIN).toISOString() };
  const switching = run({ state: 'switching', tries: 1, progress: sent });
  /** An earlier try got as far as the command the charger may have acted on. */
  const unclear = { ...sent, prioritySent: true as const };
  const pending = { certificate: CONFIRMED, station: { pendingSecurityProfile: 3 } };
  const on16 = { ...pending, station: { ...pending.station, ...ON_16 } };

  it('restarts a 2.x charger after it accepted the priority list', () => {
    const f = facts({ ...pending, answer: answer('switch_profile', 'accepted') });
    expect(step(switching, f)).toMatchObject({
      next: 'returning',
      send: 'restart',
      restartSentAt: NOW,
      progress: { switched: true },
      marks: { restarts: 1, restartAccepted: false },
    });
  });

  it('sends a 1.6 charger no reset at first: it reconnects by itself (S7)', () => {
    const f = facts({ ...on16, answer: answer('switch_profile', 'accepted') });
    expect(step(switching, f)).toMatchObject({
      next: 'returning',
      send: null,
      restartSentAt: null,
    });
  });

  it('holds the restart while a car charges that came after the switch (S7)', () => {
    const f = facts({ ...pending, station: { ...pending.station, charging: true } });
    const accepted = { ...switching, progress: { ...unclear, switched: true as const } };
    const held = step(accepted, f);
    expect(held).toMatchObject({ next: 'switching', send: null, reason: 'waiting_for_car' });
    // Not for ever: after a week the old list is written back.
    const waitingSince = { waiting_for_car: ago(WAIT_FOR_CAR_SWITCHED_MS).toISOString() };
    expect(
      step({ ...accepted, progress: { ...accepted.progress, waitingSince } }, f),
    ).toMatchObject({
      send: 'restore_profile',
      progress: { leaving: 'car_too_long' },
    });
  });

  it('counts a charger that vanishes in the middle as away, not as waiting (S8)', () => {
    const away = facts({ ...pending, station: { ...pending.station, online: false } });
    for (const progress of [unclear, { ...unclear, switched: true as const }]) {
      expect(step({ ...switching, progress }, away)).toMatchObject({
        next: 'returning',
        send: null,
        progress: { awaySince: NOW.toISOString() },
      });
    }
    // Before that the charger knows nothing of profile 3, and offline is only offline.
    expect(step(switching, away)).toMatchObject({
      next: 'switching',
      reason: 'waiting_for_connection',
    });
    const old = { ...switching, createdAt: ago(WAIT_FOR_CONNECTION_MS + 1) };
    expect(step(old, away)).toMatchObject({ next: 'failed', reason: 'offline_too_long' });
  });

  it('ends without a restart when the charger refuses, and takes the certificate back', () => {
    const f = facts({
      ...pending,
      answer: answer('switch_profile', 'refused', { detail: 'Rejected' }),
    });
    expect(step({ ...switching, progress: unclear }, f)).toMatchObject({
      next: 'failed',
      reason: 'profile_refused',
      detail: 'Rejected',
      takeBack: true,
    });
  });

  it('marks a try that follows one whose answer is unknown', () => {
    expect(step({ ...switching, progress: unclear }, facts(pending))).toMatchObject({
      send: 'switch_profile',
      marks: { switchUnclear: true },
    });
    expect(step(switching, facts(pending)).marks).not.toHaveProperty('switchUnclear');
  });

  it.each([
    ['ocpp1.6', on16, null],
    ['ocpp2.1', pending, 'restart'],
  ] as const)(
    'takes a refusal after an unclear try as unclear (A05.FR.01): %s',
    (_protocol, change, send) => {
      const again = {
        ...switching,
        tries: 2,
        progress: { ...unclear, switchUnclear: true as const },
      };
      const f = facts({ ...change, answer: answer('switch_profile', 'refused') });
      expect(step(again, f)).toMatchObject({ next: 'returning', send, takeBack: false });
    },
  );

  it('keeps every way open when the priority list got no answer three times', () => {
    const f = facts({ ...pending, answer: answer('switch_profile', 'no_answer') });
    expect(step(switching, f)).toMatchObject({
      next: 'switching',
      deadlineAt: ahead(RETRY_WAIT_MS),
    });
    expect(step({ ...switching, tries: 3, progress: unclear }, f)).toMatchObject({
      next: 'failed',
      reason: 'no_answer',
      takeBack: false,
    });
    // Nothing on the charger names profile 3 before the priority list went out.
    expect(step({ ...switching, tries: 3 }, f)).toMatchObject({ next: 'failed', takeBack: true });
  });

  it.each([
    [
      'revoked',
      { certificate: { ...CONFIRMED, status: 'revoked' as const } },
      'certificate_revoked',
    ],
    [
      'not trusted by every server for an hour',
      { certificate: { ...CONFIRMED, trustedEverywhere: false } },
      'servers_not_ready',
    ],
  ])('writes the old list back when the certificate is %s', (_name, change, leaving) => {
    const waitingSince = { waiting_for_servers: ago(WAIT_FOR_SERVERS_SWITCHED_MS).toISOString() };
    const switchSentAt = ago(6 * MIN).toISOString();
    const progress = { ...unclear, switchSentAt, switched: true as const, waitingSince };
    expect(step({ ...switching, progress }, facts({ ...pending, ...change }))).toMatchObject({
      send: 'restore_profile',
      progress: { leaving },
    });
    // A 1.6 charger cannot be told: everything stays as it is.
    expect(step({ ...switching, progress }, facts({ ...on16, ...change }))).toMatchObject({
      next: 'failed',
      reason: leaving,
      takeBack: false,
    });
  });
});

describe('returning', () => {
  const returning = run({
    state: 'returning',
    progress: SWITCHED,
    restartSentAt: ago(5 * MIN + 1),
    deadlineAt: null,
  });
  const pending = { pendingSecurityProfile: 3 };
  const f = (station: FactChanges['station'], over: FactChanges = {}) =>
    facts({ certificate: CONFIRMED, ...over, station: { ...pending, ...station } });

  it('is done once the charger signed in with the certificate', () => {
    const used = { certificate: { ...CONFIRMED, used: true } };
    expect(
      step(returning, f({ securityProfile: 3, pendingSecurityProfile: null }, used)).next,
    ).toBe('done');
    // A lost answer to the certificate changes nothing about that.
    const lost = { certificate: { ...CERTIFICATE, used: true } };
    const early = run({ state: 'signed', progress: PREPARED });
    expect(step(early, f({ securityProfile: 3 }, lost)).next).toBe('done');
  });

  it('waits while the charger is away, and calls it Not Back Online after 15 minutes', () => {
    const away = step(returning, f({ online: false }));
    expect(away).toMatchObject({
      next: 'returning',
      progress: { awaySince: NOW.toISOString() },
    });
    const progress = { ...SWITCHED, awaySince: ago(NOT_BACK_AFTER_MS).toISOString() };
    expect(step({ ...returning, progress }, f({ online: false }))).toMatchObject({
      next: 'not_back',
      reason: 'not_back',
      takeBack: false,
    });
    // The next absence counts from its own start.
    expect(step({ ...returning, progress }, f({})).progress).not.toHaveProperty('awaySince');
  });

  it('notes what the charger said to the restart', () => {
    const progress = { ...SWITCHED, restartAccepted: false };
    const fresh = { ...returning, tries: 1, restartSentAt: ago(1000), progress };
    const after = (outcome: CommandAnswer['outcome']) =>
      step(fresh, f({}, { answer: answer('restart', outcome) }));
    expect(after('accepted').progress.restartAccepted).toBe(true);
    // It may have arrived: the connection shows it, and it is not sent again blindly.
    expect(after('no_answer')).toMatchObject({ send: null, restartSentAt: fresh.restartSentAt });
    // It never went out.
    expect(after('offline')).toMatchObject({ restartSentAt: null, progress: { restarts: 0 } });
    expect(after('refused')).toMatchObject({
      next: 'returning',
      send: null,
      restartSentAt: null,
      deadlineAt: ahead(RETRY_WAIT_MS),
      progress: { restarts: 0 },
    });
  });

  it('writes the old priority list back when the charger refuses to restart three times', () => {
    const refused = f({}, { answer: answer('restart', 'refused') });
    expect(step({ ...returning, tries: 3 }, refused)).toMatchObject({
      send: 'restore_profile',
      progress: { leaving: 'restart_refused' },
    });
  });

  it('restarts once more when the charger never went away within 5 minutes', () => {
    expect(step(returning, f({}))).toMatchObject({
      send: 'restart',
      restartSentAt: NOW,
      marks: { restarts: 2, restartAccepted: false },
    });
    // Also a crash right after it was sent changes nothing about the 5 minutes.
    const early = { ...returning, restartSentAt: ago(4 * MIN) };
    expect(step(early, f({})).send).toBeNull();
    expect(step(returning, f({ charging: true })).send).toBeNull();
  });

  const notRestarted: InstallProgress = {
    ...SWITCHED,
    restarts: 0,
    restartAccepted: false,
    switchSentAt: ago(5 * MIN + 1).toISOString(),
  };

  it('sends a 1.6 charger that did not reconnect one soft reset', () => {
    const old = { ...returning, restartSentAt: null, progress: notRestarted };
    expect(step(old, f({ protocol: 'ocpp1.6' })).send).toBe('restart');
    const early = { ...notRestarted, switchSentAt: ago(4 * MIN).toISOString() };
    expect(step({ ...old, progress: early }, f({ protocol: 'ocpp1.6' })).send).toBeNull();
  });

  it('takes no interruption before the reset for a return on the old profile (1.6)', () => {
    // The connection dropped, or the OCPP server restarted. The charger may still wait for its
    // next start: taken for a fallback, the profile it holds would lock it out there.
    const progress = { ...notRestarted, switchSentAt: ago(4 * MIN).toISOString() };
    const old = { ...returning, restartSentAt: null, progress };
    const blip = { protocol: 'ocpp1.6' as const, connectedSecurityProfile: 2 };
    expect(step(old, f({ ...blip, connectedAt: ago(3 * MIN) }))).toMatchObject({
      next: 'returning',
      send: 'restart',
    });
    expect(step(old, f({ ...blip, connectedAt: ago(MIN) })).send).toBeNull();
  });

  it('writes the priority list back when the charger ignores both restarts', () => {
    const ignored = {
      ...returning,
      restartSentAt: ago(NOT_BACK_AFTER_MS),
      progress: { ...SWITCHED, restarts: 2 },
    };
    expect(step(ignored, f({}))).toMatchObject({
      send: 'restore_profile',
      progress: { leaving: 'restart_ignored' },
    });
    // A 1.6 charger may still switch at its next start: both ways stay open.
    expect(step(ignored, f({ protocol: 'ocpp1.6' }))).toMatchObject({
      next: 'failed',
      reason: 'restart_ignored',
      takeBack: false,
    });
  });

  const back = { connectedAt: ago(3 * MIN), connectedSecurityProfile: 1 };

  it('writes the priority list back when the charger returned on the old profile', () => {
    expect(step(returning, f(back))).toMatchObject({
      next: 'returning',
      send: 'restore_profile',
      progress: { leaving: 'back_on_old_profile' },
    });
    // Not in the first two minutes: a 2.x charger may still try the new entry again.
    expect(step(returning, f({ ...back, connectedAt: ago(MIN) })).send).toBeNull();
  });

  it('restarts again when nobody knows whether the restart arrived', () => {
    const lost = { ...returning, progress: { ...SWITCHED, restartAccepted: false } };
    expect(step(lost, f(back))).toMatchObject({ send: 'restart', marks: { restarts: 2 } });
    const often = { ...lost, progress: { ...lost.progress, restarts: 3 } };
    expect(step(often, f(back)).progress.leaving).toBe('restart_ignored');
  });

  it('keeps every way open for a 1.6 charger that returned on the old profile', () => {
    // It cannot be told to forget profile 3, so it may still use it at a later start.
    expect(step(returning, f({ ...back, protocol: 'ocpp1.6' }))).toMatchObject({
      next: 'failed',
      reason: 'back_on_old_profile',
      takeBack: false,
    });
  });

  it('ends when the charger uses another registered certificate', () => {
    const other = {
      securityProfile: 3,
      pendingSecurityProfile: null,
      connectedSecurityProfile: 3,
      connectedCertificateId: 3,
      connectedAt: ago(3 * MIN),
    };
    expect(step(returning, f(other))).toMatchObject({
      next: 'failed',
      reason: 'other_certificate',
      takeBack: false,
    });
  });

  it.each([
    ['accepted', 'back_on_old_profile', 1, true],
    ['accepted', 'restart_ignored', 1, true],
    // It may still hold the new list: both ways stay open.
    ['no_answer', 'back_on_old_profile', 3, false],
    ['no_answer', 'restart_ignored', 3, false],
    ['refused', 'restart_refused', 1, false],
  ] as const)('ends after the priority list was %s (%s)', (outcome, leaving, tries, takeBack) => {
    const r = { ...returning, tries, progress: { ...SWITCHED, leaving } };
    const decision = step(r, f(back, { answer: answer('restore_profile', outcome) }));
    expect(decision).toMatchObject({ next: 'failed', reason: leaving, takeBack });
    // The page says "It may hold security profile 3" unless the station took the old list.
    expect(decision.progress.oldListBack).toBe(takeBack ? true : undefined);
  });

  it('does not wait for ever to write the list back', () => {
    const progress = { ...SWITCHED, leaving: 'back_on_old_profile' as const };
    const away = f({ online: false });
    expect(step({ ...returning, progress }, away)).toMatchObject({ next: 'returning', send: null });
    const missing = { state: 'not_back' as const, stateSince: ago(WAIT_FOR_RETURN_MS) };
    expect(step({ ...returning, ...missing, progress }, away)).toMatchObject({
      next: 'failed',
      reason: 'back_on_old_profile',
      takeBack: false,
    });
  });

  it('is done when the charger signs in with the certificate while the list is written back', () => {
    const r = { ...returning, progress: { ...SWITCHED, leaving: 'back_on_old_profile' as const } };
    const used = { certificate: { ...CONFIRMED, used: true } };
    expect(step(r, f({ securityProfile: 3 }, used)).next).toBe('done');
  });

  it('gives up when an operator took the pending profile back', () => {
    expect(step(returning, f({ pendingSecurityProfile: null }))).toMatchObject({
      send: 'restore_profile',
      progress: { leaving: 'switch_cancelled' },
    });
  });

  describe('a renewal on profile 3', () => {
    const renewing = run({ state: 'returning', progress: PREPARED, deadlineAt: ago(1) });
    const p3 = {
      securityProfile: 3,
      pendingSecurityProfile: null,
      connectedSecurityProfile: 3,
      connectedCertificateId: 3,
      connectedWithOurs: true,
    };

    it('closes the connection once after 15 minutes, never while a car charges', () => {
      expect(step({ ...renewing, deadlineAt: ahead(1) }, f(p3)).send).toBeNull();
      expect(step(renewing, f({ ...p3, charging: true })).send).toBeNull();
      expect(step(renewing, f(p3))).toMatchObject({
        next: 'returning',
        send: 'close_connection',
        deadlineAt: ahead(NOT_BACK_AFTER_MS),
        marks: { closedAt: NOW.toISOString() },
      });
    });

    it('keeps both certificates when the charger came back with the old one', () => {
      // It may use the new one at its next start.
      const closed = {
        ...renewing,
        progress: { ...PREPARED, closedAt: ago(5 * MIN).toISOString() },
      };
      expect(step(closed, f({ ...p3, connectedAt: ago(3 * MIN) }))).toMatchObject({
        next: 'failed',
        reason: 'back_on_old_certificate',
        takeBack: false,
      });
      expect(step(closed, f({ ...p3, connectedAt: ago(MIN) })).next).toBe('returning');
    });

    it('believes the charger that says it threw the new certificate away', () => {
      const waiting = { ...renewing, deadlineAt: ahead(5 * MIN) };
      const discarded = { certificate: { ...CONFIRMED, discarded: true } };
      expect(step(waiting, f(p3, discarded))).toMatchObject({
        next: 'failed',
        reason: 'back_on_old_certificate',
        takeBack: true,
      });
    });

    it('keeps the certificate of a charger that ignored the closed connection', () => {
      const closed = {
        ...renewing,
        progress: { ...PREPARED, closedAt: ago(16 * MIN).toISOString() },
      };
      expect(step(closed, f(p3))).toMatchObject({
        next: 'failed',
        reason: 'back_on_old_certificate',
        takeBack: false,
      });
    });
  });
});

describe('not back', () => {
  const missing = run({
    state: 'not_back',
    progress: SWITCHED,
    restartSentAt: ago(DAY),
    stateSince: ago(DAY),
  });
  const pending = { pendingSecurityProfile: 3 };

  it('stays open for 7 days, with every way in', () => {
    const away = facts({ certificate: CONFIRMED, station: { ...pending, online: false } });
    expect(step(missing, away)).toMatchObject({ next: 'not_back', reason: 'not_back' });
    expect(step({ ...missing, stateSince: ago(WAIT_FOR_RETURN_MS + 1) }, away)).toMatchObject({
      next: 'failed',
      reason: 'not_back',
      takeBack: false,
    });
  });

  it('ends as done or on the old profile when the charger returns late', () => {
    const used = facts({
      certificate: { ...CONFIRMED, used: true },
      station: { securityProfile: 3 },
    });
    expect(step(missing, used).next).toBe('done');
    const old = facts({
      certificate: CONFIRMED,
      station: { ...pending, connectedAt: ago(3 * MIN) },
    });
    expect(step(missing, old)).toMatchObject({
      send: 'restore_profile',
      progress: { leaving: 'back_on_old_profile' },
    });
  });
});

describe('a run on a station that may hold profile 3 from before', () => {
  const pending = { pendingSecurityProfile: 3 };
  const on16 = { ...pending, ...ON_16 };
  const sent = {
    ...PREPARED,
    prioritySent: true as const,
    switchSentAt: ago(MIN).toISOString(),
    mayHoldProfile: true as const,
  };

  it('notes it at the first look, and keeps it when the authority changes', () => {
    const first = step(run({ state: 'queued' }), facts({ station: pending }));
    expect(first.progress.mayHoldProfile).toBe(true);
    const old = run({ state: 'preparing', progress: { ...first.progress, authorityId: 'cca_0' } });
    expect(step(old, facts({ station: pending })).progress.mayHoldProfile).toBe(true);
    // Pending because of this run is something else.
    const own = run({ state: 'switching', progress: { switchSentAt: ago(1000).toISOString() } });
    const f = facts({ certificate: CONFIRMED, station: pending });
    expect(step(own, f).progress).not.toHaveProperty('mayHoldProfile');
  });

  it.each([
    ['ocpp1.6', ON_16],
    ['ocpp2.1', {}],
  ] as const)(
    'takes its refusal of the first try as unclear (A05.FR.01, %s)',
    (_protocol, change) => {
      const f = facts({ certificate: CONFIRMED, station: { ...pending, ...change } });
      const ready = run({ state: 'installed', progress: { ...PREPARED, mayHoldProfile: true } });
      expect(step({ ...ready, stateSince: ago(DAY) }, f)).toMatchObject({
        send: 'switch_profile',
        marks: { switchUnclear: true },
      });
      const refused = { ...f, answer: answer('switch_profile', 'refused') };
      const switching = run({
        state: 'switching',
        tries: 1,
        progress: { ...sent, switchUnclear: true },
      });
      expect(step(switching, refused)).toMatchObject({ next: 'returning', takeBack: false });
    },
  );

  it('takes nothing back, however the run ends', () => {
    const ends: [InstallRun, InstallFacts][] = [
      [
        run({ state: 'signed', progress: PREPARED }),
        facts({
          certificate: { ...CERTIFICATE, status: 'revoked', refused: true },
          station: on16,
        }),
      ],
      [
        run({ state: 'installed', progress: PREPARED }),
        facts({ certificate: { ...CONFIRMED, status: 'revoked' }, station: on16 }),
      ],
      [
        run({ state: 'installed', progress: PREPARED }),
        facts({ certificate: CONFIRMED, station: { ...on16, blocked: true } }),
      ],
      [
        run({ state: 'installed', progress: PREPARED, createdAt: ago(MAX_RUN_MS) }),
        facts({ certificate: CONFIRMED, station: on16 }),
      ],
      // 2.x: the list it had before may name profile 3 too.
      [
        run({ state: 'returning', progress: { ...sent, leaving: 'back_on_old_profile' } }),
        facts({
          certificate: CONFIRMED,
          station: pending,
          answer: answer('restore_profile', 'accepted'),
        }),
      ],
    ];
    for (const [r, f] of ends) {
      expect(step(r, f)).toMatchObject({ next: 'failed', takeBack: false });
    }
  });
});

describe('the proof', () => {
  const on3 = {
    securityProfile: 3,
    pendingSecurityProfile: null,
    connectedSecurityProfile: 3,
    connectedCertificateId: 3,
    connectedWithOurs: true,
  };

  it('is any certificate of the CSMS for an installation, in every state', () => {
    const f = facts({ station: on3, certificate: CONFIRMED });
    for (const state of ['queued', 'preparing', 'signed', 'returning', 'not_back'] as const) {
      expect(step(run({ state, progress: { fromProfile: 2 } }), f).next).toBe('done');
    }
    expect(signedInWith({ fromProfile: 2 }, f)).toBe(3);
  });

  it('is the certificate of the run for a renewal', () => {
    const f = facts({ station: on3, certificate: CONFIRMED });
    expect(signedInWith({ fromProfile: 3 }, f)).toBeNull();
    const used = facts({ station: on3, certificate: { ...CONFIRMED, used: true } });
    expect(signedInWith({ fromProfile: 3 }, used)).toBe(CONFIRMED.id);
  });

  it('is no certificate of somebody else, and none before the station is on profile 3', () => {
    const other = facts({ station: { ...on3, connectedWithOurs: false } });
    expect(signedInWith({ fromProfile: 2 }, other)).toBeNull();
    const early = facts({ station: { ...on3, securityProfile: 2 } });
    expect(signedInWith({ fromProfile: 2 }, early)).toBeNull();
  });
});

describe('every wait has an end', () => {
  it.each(['waiting_for_car', 'waiting_for_servers'] as const)(
    'a short disconnect does not start it again: %s',
    (reason) => {
      const at = ago(DAY - MIN).toISOString();
      const waiting = run({
        state: 'installed',
        progress: { ...PREPARED, waitingSince: { [reason]: at } },
      });
      const f = (online: boolean) =>
        facts({
          certificate: { ...CONFIRMED, trustedEverywhere: reason === 'waiting_for_car' },
          station: { online, charging: reason === 'waiting_for_car' && online },
        });
      const away = step(waiting, f(false));
      expect(away.reason).toBe('waiting_for_connection');
      const back = step({ ...waiting, progress: away.progress }, f(true));
      expect(back).toMatchObject({ reason, progress: { waitingSince: { [reason]: at } } });
    },
  );

  const since = (reason: 'waiting_for_car' | 'waiting_for_servers', ms: number) => ({
    ...PREPARED,
    waitingSince: { [reason]: ago(ms).toISOString() },
  });

  it.each([
    ['preparing', 'waiting_for_servers', WAIT_FOR_SERVERS_MS, 'servers_not_ready'],
    ['installed', 'waiting_for_servers', WAIT_FOR_SERVERS_MS, 'servers_not_ready'],
    ['installed', 'waiting_for_car', WAIT_FOR_CAR_MS, 'car_too_long'],
  ] as const)('%s, %s', (state, reason, limit, failure) => {
    const f =
      reason === 'waiting_for_car'
        ? facts({ certificate: CONFIRMED, station: { charging: true } })
        : facts({
            authority: { ...AUTHORITY, trustedEverywhere: false },
            certificate: { ...CONFIRMED, trustedEverywhere: false },
          });
    const early = run({ state, progress: since(reason, limit - 1000) });
    expect(step(early, f)).toMatchObject({ next: state, reason });
    expect(step(run({ state, progress: since(reason, limit) }), f)).toMatchObject({
      next: 'failed',
      reason: failure,
    });
    // Another wait of the same kind starts anew.
    expect(step(early, facts({ certificate: CONFIRMED })).progress).not.toHaveProperty(
      'waitingSince',
    );
  });

  it('no run is open for more than 60 days', () => {
    for (const state of ['queued', 'installed', 'returning', 'not_back'] as const) {
      const old = run({ state, progress: SWITCHED, createdAt: ago(MAX_RUN_MS) });
      expect(step(old, facts({ certificate: CONFIRMED }))).toMatchObject({
        next: 'failed',
        reason: 'took_too_long',
        takeBack: false,
      });
    }
  });
});

describe('a final run', () => {
  it.each(['done', 'failed', 'cancelled'] as const)('never changes: %s', (state) => {
    const f = facts({ certificate: { ...CONFIRMED, used: true }, station: { securityProfile: 3 } });
    const decision = advanceInstall(run({ state, progress: SWITCHED }), f, NOW);
    expect(decision).toMatchObject({ next: state, send: null, nextActionAt: null });
  });
});

describe('an authority whose certificates the operator signs by hand', () => {
  const waiting = run({
    state: 'requested',
    tries: 1,
    requestedAt: ago(MIN),
    deadlineAt: ahead(MIN),
    progress: PREPARED,
  });

  it('waits for the signature for 30 days, whatever the time limit of the request', () => {
    const f = facts({ authority: BY_HAND, request: REQUEST });
    const first = step(waiting, f);
    expect(first).toMatchObject({ next: 'requested', send: null, reason: 'waiting_for_signature' });
    const since = (ms: number): InstallRun => ({
      ...waiting,
      createdAt: ago(40 * DAY),
      deadlineAt: ago(DAY),
      progress: {
        ...PREPARED,
        waitingSince: { waiting_for_signature: ago(ms).toISOString() },
      },
    });
    expect(step(since(WAIT_FOR_SIGNATURE_MS - MIN), f)).toMatchObject({
      send: null,
      reason: 'waiting_for_signature',
    });
    expect(step(since(WAIT_FOR_SIGNATURE_MS), f)).toMatchObject({
      next: 'failed',
      reason: 'not_signed',
    });
  });

  it('asks again while no request has arrived, and never waits for its own signature', () => {
    const late = { ...waiting, deadlineAt: ago(MIN) };
    expect(step(late, facts({ authority: BY_HAND })).send).toBe('request_certificate');
    expect(step(waiting, facts({ request: REQUEST })).reason).toBeNull();
  });

  it('does not wait 30 days for a second request that never came (RSA, second try)', () => {
    // The first request was signed, and the charger refused the certificate.
    const f = facts({
      authority: { ...BY_HAND, rsaOnly: true },
      request: { ...REQUEST, pending: false },
      certificate: { ...CERTIFICATE, refused: true, status: 'revoked' },
    });
    const progress = {
      ...PREPARED,
      rsaAuthority: true,
      refusedCertificateId: CERTIFICATE.id,
    } as const;
    const second = { ...waiting, deadlineAt: ago(MIN), progress };
    expect(step(second, f)).toMatchObject({ send: 'request_certificate', reason: null });
    expect(step({ ...second, tries: MAX_TRIES }, f)).toMatchObject({
      next: 'failed',
      reason: 'no_request',
    });
  });

  it('ends when the operator rejects the request', () => {
    const f = facts({ authority: BY_HAND, request: { ...REQUEST, rejected: true } });
    expect(step(waiting, f)).toMatchObject({ next: 'failed', reason: 'request_rejected' });
  });

  it('prepares again once another authority signs', () => {
    const f = facts({ authority: { ...AUTHORITY, id: 'cca_2' }, request: REQUEST });
    expect(step(waiting, f)).toMatchObject({ next: 'preparing', send: 'check_roots' });
  });

  const ON_3 = { securityProfile: 3, connectedTls: true, connectedSecurityProfile: 3 } as const;
  const renewal = run({ progress: { ...PREPARED, fromProfile: 3 } });

  it('asks a renewing charger without a place at the gate: nothing interrupts it yet (S8)', () => {
    for (const station of [ON_3, { ...ON_3, charging: true }]) {
      const f = facts({
        station,
        authority: BY_HAND,
        gate: 'too_many_changing',
        answer: answer('check_roots', 'accepted', {
          roots: { listed: true, server: true, authority: true },
        }),
      });
      expect(step(renewal, f)).toMatchObject({ next: 'requested', send: 'request_certificate' });
      expect(step(renewal, { ...f, authority: AUTHORITY }).send).toBeNull();
    }
  });

  const stored = { ...CERTIFICATE, sent: false };
  const signed = run({ state: 'signed', requestedAt: ago(DAY), progress: PREPARED });

  it('sends what was signed, and counts its tries from there', () => {
    const f = facts({ authority: BY_HAND, request: REQUEST, certificate: stored });
    expect(step(waiting, f)).toMatchObject({ next: 'signed', tries: 0, deadlineAt: null });
    expect(step(signed, f)).toMatchObject({
      next: 'signed',
      send: 'send_certificate',
      tries: 1,
      marks: { certificateSentAt: NOW.toISOString() },
    });
  });

  it('sends it to a renewing charger only without a car and with a place (S7, S8)', () => {
    const f = facts({ station: ON_3, authority: BY_HAND, certificate: stored });
    expect(step(signed, f).send).toBe('send_certificate');
    expect(step(signed, facts({ ...f, station: { ...ON_3, charging: true } }))).toMatchObject({
      send: null,
      reason: 'waiting_for_car',
    });
    expect(step(signed, { ...f, gate: 'charger_lost' })).toMatchObject({
      send: null,
      reason: 'waiting_for_turn',
    });
    expect(
      step(signed, { ...f, certificate: { ...stored, trustedEverywhere: false } }),
    ).toMatchObject({ send: null, reason: 'waiting_for_servers' });
    // The gate closed, or a car came, between the decision and the command.
    const tried = { ...signed, tries: 1 };
    expect(step(tried, { ...f, answer: answer('send_certificate', 'held') })).toMatchObject({
      send: null,
      reason: 'waiting_for_turn',
      tries: 0,
    });
  });

  it('waits for the reconnection after the certificate was sent, not after it was signed', () => {
    const installed = run({
      state: 'installed',
      stateSince: ago(MIN / 4),
      progress: { ...PREPARED, certificateSentAt: ago(MIN / 3).toISOString() },
    });
    const f = facts({
      station: { connectedAt: ago(MIN / 2) },
      certificate: { ...CONFIRMED, sentAt: ago(DAY) },
    });
    expect(step(installed, f).send).toBeNull();
    expect(step(installed, facts({ ...f, station: { connectedAt: ago(1000) } })).send).toBe(
      'switch_profile',
    );
  });
});

describe('a charger that knows only RSA', () => {
  const RSA = { rsaAuthority: true };
  const refusedRoot = facts({
    ...RSA,
    answer: answer('install_authority_root', 'refused', { detail: 'Rejected' }),
  });
  const preparing = run({ tries: 1, progress: { ...ASKED, serverRoot: 'listed' } });

  it('gets the RSA authority once it refused the root of the other one', () => {
    expect(step(preparing, refusedRoot)).toMatchObject({
      next: 'preparing',
      send: null,
      nextActionAt: NOW,
      tries: 0,
      progress: { rsaAuthority: true },
    });
    // Without such an authority, or when that one is refused too, nothing more is tried.
    for (const f of [
      { ...refusedRoot, rsaAuthority: false },
      { ...refusedRoot, authority: { ...AUTHORITY, rsaOnly: true } },
    ]) {
      expect(step(preparing, f)).toMatchObject({
        next: 'failed',
        reason: 'authority_root_refused',
      });
    }
  });

  const refused = { ...CERTIFICATE, status: 'revoked' as const, refused: true };
  const signed = run({
    state: 'signed',
    stateSince: ago(REFUSAL_WAIT_MS),
    requestedAt: ago(DAY),
    progress: PREPARED,
  });

  it('gets it once it refused a certificate for its RSA key', () => {
    const rsaKey = { ...refused, forRsaKey: true };
    const next = step(signed, facts({ ...RSA, certificate: rsaKey }));
    expect(next).toMatchObject({
      next: 'preparing',
      send: null,
      progress: { rsaAuthority: true, refusedCertificateId: 7 },
    });
    // The refused certificate is the newest one of the run until the next one is signed.
    const again = run({
      state: 'requested',
      tries: 1,
      requestedAt: ago(DAY),
      deadlineAt: ahead(MIN),
      progress: {
        ...PREPARED,
        ...next.progress,
        authorityId: 'cca_1',
        serverRootFingerprint: 'SR',
      },
    });
    expect(step(again, facts({ ...RSA, certificate: rsaKey }))).toMatchObject({
      next: 'requested',
      send: null,
    });
    for (const change of [
      { rsaAuthority: false, certificate: rsaKey },
      { ...RSA, certificate: refused },
      { ...RSA, certificate: rsaKey, authority: { ...AUTHORITY, rsaOnly: true } },
    ]) {
      expect(step(signed, facts(change))).toMatchObject({
        next: 'failed',
        reason: 'certificate_refused',
        takeBack: true,
      });
    }
  });
});

describe('a charger that keeps only the newest root', () => {
  const both: InstallProgress = {
    ...ASKED,
    serverRootSent: true,
    authorityRootSent: true,
    owesRoot: true,
  };
  const lists = (server: boolean, authority = false, listed = true) =>
    answer('check_roots', 'accepted', { roots: { listed, server, authority } });
  const on2 = { securityProfile: 2, connectedTls: true };

  it.each([
    ['on TLS', on2],
    ['without TLS', { securityProfile: 1, connectedTls: false }],
    ['that renews', { securityProfile: 3, connectedTls: true, connectedSecurityProfile: 3 }],
  ])('gets the root of the server back, and nothing more changes: %s', (_name, station) => {
    const back = step(run({ progress: both }), facts({ station, answer: lists(false, true) }));
    expect(back).toMatchObject({
      next: 'preparing',
      send: 'install_server_root',
    });
    const given = run({ tries: 1, progress: { ...back.progress, ...back.marks } });
    // Neither an operator nor an obstacle ends the run before it has that root again.
    expect(cancellable(given)).toBe(false);
    expect(onRevocation(given)).toBe('ends_after_root');
    for (const outcome of ['refused', 'no_answer'] as const) {
      const said = facts({
        station: { ...station, blocked: true },
        authority: null,
        answer: answer('install_server_root', outcome),
      });
      const waits = step({ ...given, tries: MAX_TRIES }, said);
      expect(waits).toMatchObject({ next: 'preparing', send: null });
      const again = run({ tries: 4, deadlineAt: ago(1), progress: waits.progress });
      expect(step(again, facts({ station }))).toMatchObject({ send: 'check_roots' });
    }
    const said = step(given, facts({ station, answer: answer('install_server_root', 'accepted') }));
    expect(said.send).toBe('check_roots');
    const last = run({ tries: 1, progress: said.progress });
    expect(step(last, facts({ station, answer: lists(true, false) }))).toMatchObject({
      next: 'failed',
      reason: 'newest_root_only',
    });
  });

  it('gets it back after its certificate was revoked, and asks for no new one', () => {
    const progress = { ...both, endsWith: 'certificate_revoked' } as const;
    const lost = facts({ station: on2, answer: lists(false, true) });
    expect(step(run({ progress }), lost).send).toBe('install_server_root');
    // With both roots in their place it would ask for the certificate now.
    const there = facts({ station: on2, answer: lists(true, true) });
    expect(step(run({ progress }), there)).toMatchObject({
      next: 'failed',
      send: null,
      reason: 'certificate_revoked',
    });
  });

  it('waits for its next connection while nobody knows how it connects', () => {
    const f = facts({ station: { ...on2, connectedTls: null }, answer: lists(false) });
    expect(startObstacle(f)).toBeNull();
    expect(step(run({ progress: ASKED }), f)).toMatchObject({
      send: null,
      reason: 'waiting_for_connection',
    });
  });

  it('goes on when both are there after all', () => {
    const f = facts({ station: on2, answer: lists(true, true) });
    const decision = step(run({ progress: { ...both, givenBack: true } }), f);
    // Looked at like any other one again, now that it owes nothing.
    expect(decision).toMatchObject({ next: 'preparing', send: null, nextActionAt: NOW });
    expect(decision.progress).not.toHaveProperty('owesRoot');
    expect(step(run({ progress: decision.progress }), f).send).toBe('request_certificate');
  });

  it('gets it first and last when it lists no roots', () => {
    const silent = { ...ASKED, support: { ...SUPPORT, listsRoots: false } };
    const before = step(run({ progress: silent }), facts({ station: on2 }));
    // The first root it gets may replace the built-in ones.
    expect(before).toMatchObject({ send: 'install_server_root', marks: {} });
    const has = facts({ station: on2, answer: answer('install_server_root', 'accepted') });
    const first = step(run({ tries: 1, progress: before.progress }), has);
    expect(first).toMatchObject({ send: 'install_authority_root', marks: { owesRoot: true } });
    const after = run({ tries: 1, progress: { ...first.progress, ...first.marks } });
    // Without an answer it may have the authority: the root of its connection goes out all the same.
    for (const outcome of ['accepted', 'no_answer'] as const) {
      const said = facts({ station: on2, answer: answer('install_authority_root', outcome) });
      const next = step({ ...after, tries: MAX_TRIES }, said);
      expect(next.send).toBe('install_server_root');
      const given = run({ tries: 1, progress: next.progress });
      const ready = facts({ station: on2, answer: answer('install_server_root', 'accepted') });
      const end = step(given, ready);
      expect(end.progress).not.toHaveProperty('owesRoot');
      expect(step(run({ progress: end.progress }), facts({ station: on2 })).send).toBe(
        'request_certificate',
      );
    }
  });

  it('owes nothing for a root that never went out', () => {
    const silent = {
      ...ASKED,
      support: { ...SUPPORT, listsRoots: false },
      owesRoot: true,
    } as const;
    for (const outcome of ['offline', 'not_sent'] as const) {
      const said = facts({ station: on2, answer: answer('install_authority_root', outcome) });
      expect(step(run({ tries: 1, progress: silent }), said).progress).not.toHaveProperty(
        'owesRoot',
      );
    }
  });
});

describe('a Local Controller (S16)', () => {
  const controller = { controller: true, securityProfile: 2, connectedSecurityProfile: 2 };
  const behindGateway = { ...controller, connectedTls: false, gatewayRoot: 'GW' };

  it('is never told to restart, in any state, back or not', () => {
    const states = ['preparing', 'requested', 'signed', 'installed'] as const;
    const after = ['switching', 'returning', 'not_back'] as const;
    let looked = 0;
    for (const state of [...states, ...after]) {
      for (const online of [true, false]) {
        for (const back of [0, 1, 2, 3]) {
          for (const since of [0, MIN, RESTART_AGAIN_AFTER_MS + MIN, DAY]) {
            const switchSentAt = ago(since + MIN).toISOString();
            const progress: InstallProgress = { ...PREPARED, switchSentAt, switched: true };
            const r = run({ state, stateSince: ago(since), progress });
            const connectedAt = back === 0 ? ago(2 * DAY) : ago(since);
            const f = facts({
              station: {
                ...controller,
                pendingSecurityProfile: 3,
                connectedTls: true,
                online,
                connectedAt,
              },
              certificate: CONFIRMED,
            });
            step(r, f);
            looked += 1;
          }
        }
      }
    }
    expect(looked).toBe(224);
  });

  it('ends the run when it came back with its password', () => {
    const switchSentAt = ago(10 * MIN).toISOString();
    const r = run({
      state: 'returning',
      stateSince: ago(9 * MIN),
      progress: { ...PREPARED, switchSentAt, switched: true },
    });
    const station = {
      ...controller,
      pendingSecurityProfile: 3,
      connectedTls: true,
      connectedAt: ago(5 * MIN),
    };
    expect(step(r, facts({ station, certificate: CONFIRMED }))).toMatchObject({
      next: 'failed',
      reason: 'back_on_old_profile',
    });
  });

  it('cannot start behind a gateway: it keeps the web address of its setup', () => {
    expect(startObstacle(facts({ station: behindGateway }))).toBe('gateway_ends_encryption');
    expect(startObstacle(facts({ station: { ...behindGateway, controller: false } }))).toBeNull();
  });
});
