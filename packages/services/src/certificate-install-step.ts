// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one decision of a certificate installation: what happens next. Pure: every fact comes in, and
// nothing is sent or stored here (certificate-install.ts does both). It never closes the old way in
// before the charger has signed in with its new certificate.

import type { certificateInstallStateEnum } from '@evtivity/database';
import type { GateClosed } from './certificate-gate.js';
import { nextRoot } from './root-order.js';
import type { RootName, RootPlan } from './root-order.js';

export type InstallState = (typeof certificateInstallStateEnum.enumValues)[number];

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

/** Tries of one command, and of the request. */
export const MAX_TRIES = 3;
/** How often a run looks at a station that is about to answer, request or return. */
export const POLL_MS = 5 * SECOND;
/** The same while it waits for a car, a connection or the OCPP servers, which may take long. */
export const LONG_POLL_MS = 30 * SECOND;
/** After a command without an answer. */
export const RETRY_WAIT_MS = 2 * MINUTE;
/** From an accepted trigger to the station's certificate request. */
export const REQUEST_WAIT_MS = 10 * MINUTE;
/** A station reconnects after it accepted a certificate (A02.FR.08); the switch waits for that. */
export const RECONNECT_WAIT_MS = MINUTE;
/** After a refusal: the certificate of a second request may be on its way. */
export const REFUSAL_WAIT_MS = MINUTE / 2;
/** A station that did not go offline by then gets its restart once more. */
export const RESTART_AGAIN_AFTER_MS = 5 * MINUTE;
export const NOT_BACK_AFTER_MS = 15 * MINUTE;
/** A renewal: after that the CSMS closes the connection of a station that did not do it itself. */
export const RENEWAL_RECONNECT_MS = 2 * MINUTE;
/** A station on its old way in for this long is taken to stay there. */
export const SETTLED_AFTER_MS = 2 * MINUTE;
export const WAIT_FOR_CONNECTION_MS = 30 * DAY;
export const WAIT_FOR_RETURN_MS = 7 * DAY;
/** Waiting for a car, before the switch and after the station may have heard of it. */
export const WAIT_FOR_CAR_MS = 30 * DAY;
export const WAIT_FOR_CAR_SWITCHED_MS = 7 * DAY;
/** Waiting until every OCPP server trusts the authority, before the switch and after it. */
export const WAIT_FOR_SERVERS_MS = DAY;
export const WAIT_FOR_SERVERS_SWITCHED_MS = 60 * MINUTE;
/** Of the root of its connection, once a station may have lost it: nothing else counts until then. */
const PRESENT_ROOT_TRIES = 30;
/** Restarts of one run, whatever became of them. */
export const MAX_RESTARTS = 3;
/** For the operator, who signs the request by hand outside of the CSMS. */
export const WAIT_FOR_SIGNATURE_MS = 30 * DAY;
/** No run is open longer than this, whatever it waits for. */
export const MAX_RUN_MS = 60 * DAY;

export type InstallCommand =
  | 'check_support'
  | 'set_organization'
  | 'check_roots'
  | 'install_server_root'
  | 'install_authority_root'
  /** A run of a batch Install Server Root (root-install-step.ts). */
  | 'install_next_root'
  | 'install_gateway_root'
  /** Reset OnIdle, Soft on 1.6, in a root run. */
  | 'restart_for_root'
  | 'request_certificate'
  | 'send_certificate'
  /** 2.x: the network profile and the priority list. 1.6: SecurityProfile. */
  | 'switch_profile'
  /** Reset OnIdle; Soft on 1.6. */
  | 'restart'
  /** 2.x: the priority list as it was. */
  | 'restore_profile'
  | 'close_connection';

/** Why a run waits. */
export type WaitReason =
  | 'waiting_for_group'
  /** The gate is closed (certificate-gate.ts): others change now, or one did not come back. */
  | 'waiting_for_turn'
  | 'waiting_for_connection'
  | 'waiting_for_servers'
  | 'waiting_for_car'
  /** The authority has no private key in the CSMS, and nobody has signed the request yet. */
  | 'waiting_for_signature';

/** Waits with a limit of their own. */
export type LimitedWait = 'waiting_for_servers' | 'waiting_for_car' | 'waiting_for_signature';

/** Why the station's old way in stays its only one after the switch. */
export type LeavingReason =
  | 'back_on_old_profile'
  | 'restart_refused'
  | 'restart_ignored'
  | 'switch_cancelled'
  | 'certificate_revoked'
  | 'servers_not_ready'
  | 'car_too_long';

/**
 * Why client certificates cannot work at the web address of the chargers (section 6): something
 * ends the encryption before the OCPP server, or the server certificate is for another host.
 */
export type AddressProblem = 'address_ends_encryption' | 'address_other_host';

export type FailureReason =
  | LeavingReason
  | AddressProblem
  | 'blocked'
  | 'no_credentials'
  | 'behind_controller'
  /** Its Local Controller has no certificate itself, or cannot check those of its chargers. */
  | 'controller_not_ready'
  /** A Local Controller that does not run the EVtivity extension. */
  | 'other_controller'
  | 'profile_change_pending'
  | 'name_not_allowed'
  | 'no_authority'
  | 'interface_required'
  | 'tls_address_missing'
  /** OCPP 1.6 on security profile 1: it knows no address with encryption, and takes none. */
  | 'address_not_encrypted'
  | 'gateway_ends_encryption'
  /** Behind a gateway, and it does not list its roots: nobody could see that it lost that one. */
  | 'gateway_root_unseen'
  | 'not_supported'
  | 'other_server'
  | 'server_root_unknown'
  | 'server_root_refused'
  | 'server_root_not_kept'
  /** It threw the root of its connection away for a new one, and the run gave that one back. */
  | 'newest_root_only'
  | 'next_root_refused'
  | 'next_root_not_kept'
  /** A root for a gateway, and the station is not behind one. */
  | 'not_behind_gateway'
  | 'authority_root_refused'
  | 'authority_root_not_kept'
  | 'trigger_refused'
  | 'no_request'
  | 'request_refused'
  | 'request_rejected'
  | 'not_signed'
  | 'certificate_refused'
  | 'one_root_only'
  | 'profile_refused'
  | 'back_on_old_certificate'
  | 'other_certificate'
  | 'no_answer'
  | 'offline_too_long'
  | 'took_too_long'
  /** The root was removed, or its batch was cancelled, before it went to the station. */
  | 'root_withdrawn'
  /** The CSMS had an error again and again: nobody knows what the station did meanwhile. */
  | 'step_failed';

export type InstallReason = WaitReason | FailureReason | 'not_back';

/**
 * How the CSMS knows that the station has a root (section 7), or why the root of the authority was
 * not sent: the station holds one root only, or the root of the server, which goes first, is unknown.
 */
export type RootProof =
  | 'connection'
  | 'listed'
  | 'accepted'
  | 'one_root_only'
  | 'server_root_unknown';

export interface StationSupport {
  /** AdditionalRootCertificateCheck: it holds one CSMS root and takes only one that this one signed. */
  oneRootOnly: boolean;
  /** MaxCertificateChainSize; null when the station names none. */
  maxChainLength: number | null;
  listsRoots: boolean;
}

/** What a run has done and learned; stored with it. Times are ISO strings. */
export interface InstallProgress {
  /** The security profile of the station when the run was started. */
  fromProfile?: number;
  /**
   * Profile 3 was pending before this run sent its switch: an earlier run or an operator told the
   * station, and it may use it at any start. So a refusal of the switch says nothing (A05.FR.01),
   * and nothing is taken back when this run ends.
   */
  mayHoldProfile?: true;
  /** The authority and the server root the steps below are about. */
  authorityId?: string;
  serverRootFingerprint?: string | null;
  support?: StationSupport;
  organization?: true;
  serverRootSent?: true;
  authorityRootSent?: true;
  gatewayRootSent?: true;
  /** The gateway root of the connection when the run began, SHA-256. */
  gatewayRoot?: string;
  /**
   * It got another root since it was seen with the one of its connection. While this is set nothing
   * ends the run but that root: neither an operator nor an obstacle.
   */
  owesRoot?: true;
  /** That root vanished and went to it again. */
  givenBack?: true;
  /** Why the run ends once the station has the root of its connection. */
  endsWith?: FailureReason;
  serverRoot?: RootProof;
  authorityRoot?: RootProof;
  /** The root of a batch Install Server Root: sent, and since when every root is in its place. */
  nextRootSent?: true;
  nextRootAt?: string;
  /** It came back with that root, and is asked for its roots once more. */
  tested?: true;
  /**
   * The station refused the repeat of this certificate: it may hold it, or have lost the key of
   * its request. The run asked for another one.
   */
  unclearCertificateId?: number;
  /** The station refused this certificate, and the run tries once more with the RSA authority. */
  refusedCertificateId?: number;
  /** It goes on with the authority for stations that know only RSA. */
  rsaAuthority?: true;
  /** When the run sent a certificate that was signed by hand. */
  certificateSentAt?: string;
  /** Before the commands of the switch went out. */
  switchSentAt?: string;
  /** Before the priority list, or the 1.6 SecurityProfile, went out: the station may hold it. */
  prioritySent?: true;
  /** An earlier try of the switch may have arrived, so a refusal of a later one says nothing. */
  switchUnclear?: true;
  /** The station accepted the switch, or may have. */
  switched?: true;
  /**
   * When it passed the gate and was told to change: from then on it may be out of service, until the
   * run ends. For a renewal that is the request, because the station reconnects by itself.
   */
  changing?: string;
  /**
   * It gave its place at the gate back, because something that may take long came in between: a car,
   * or servers that are not ready. It counts again while it is offline, and takes a place again
   * before the next command that interrupts it (`startChange`).
   */
  released?: string;
  /** Restarts sent, and whether the station accepted the last one. */
  restarts?: number;
  restartAccepted?: boolean;
  /** The run gives up and writes the old priority list back. */
  leaving?: LeavingReason;
  /** The station accepted the old priority list, so it no longer holds profile 3. */
  oldListBack?: true;
  /** A renewal: the CSMS closed the connection, so that the station comes back with the new certificate. */
  closedAt?: string;
  /** Since when it waits for a car or the OCPP servers, until that is over: each has a limit. */
  waitingSince?: Partial<Record<LimitedWait, string>>;
  /** The station is offline in the middle of its switch or renewal. */
  awaySince?: string;
}

export interface InstallRun {
  state: InstallState;
  /** Tries of the command or request it is at. */
  tries: number;
  createdAt: Date;
  stateSince: Date;
  /** The end of the current wait: for an answer, for the request, for the return. */
  deadlineAt: Date | null;
  requestedAt: Date | null;
  restartSentAt: Date | null;
  progress: InstallProgress;
}

export interface CommandAnswer {
  command: InstallCommand;
  /**
   * `no_answer`: it may have arrived. `offline` and `not_sent`: it never went out.
   * `not_supported`: the station does not know the command. `held`: the gate had closed meanwhile.
   */
  outcome: 'accepted' | 'refused' | 'not_supported' | 'no_answer' | 'offline' | 'not_sent' | 'held';
  /** The station's own words. */
  detail: string | null;
  /** `check_support`, accepted. */
  support?: StationSupport;
  /** `check_support`: the station names another server than the CSMS sees. */
  otherServer?: boolean;
  /** `check_roots`, accepted: which roots the station lists; `listed` false when it lists none at all. */
  roots?: {
    listed: boolean;
    server: boolean;
    authority: boolean;
    next?: boolean;
    gateway?: boolean;
  };
}

export interface InstallFacts {
  station: {
    blocked: boolean;
    protocol: 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1';
    securityProfile: number;
    pendingSecurityProfile: number | null;
    online: boolean;
    /** The last sign-in: when, on which profile, with which certificate row. */
    connectedAt: Date | null;
    connectedSecurityProfile: number | null;
    connectedCertificateId: number | null;
    /** That certificate is of an authority of the CSMS, and accepted. */
    connectedWithOurs: boolean;
    /**
     * Whether the TLS of its last sign-in ended in the OCPP server, whose certificate it checked
     * then; null when it never signed in. False on profile 2: something before the OCPP server
     * ended it.
     */
    connectedTls: boolean | null;
    /** SHA-256 of the root of its gateway, while `rootState` calls it Proven on the station. */
    gatewayRoot: string | null;
    /** Its last BootNotification. */
    startedAt: Date | null;
    /** A session is open, or a connector charges. */
    charging: boolean;
    /** Why neither its identity nor its serial number may stand in a certificate; null when one may. */
    nameProblem: string | null;
    /** A Local Controller, or connected through one: a member, or named by its Via header. */
    /**
     * Behind a Local Controller the CSMS cannot speak for. Behind one in EVtivity mode the charger
     * signs in to the controller: `server` and `trustedEverywhere` are about that one.
     */
    behindController: boolean;
    /** Behind a Local Controller in EVtivity mode. */
    member: boolean;
    /** It is behind a controller that cannot carry a charger on security profile 3 now. */
    controllerNotReady: boolean;
    /**
     * An EVtivity Local Controller itself: it opens its connection anew when it is told to use its
     * certificate, and never restarts for it, because its chargers are behind it (S16).
     */
    controller: boolean;
    /** A controller the CSMS cannot tell that: of another maker, or it never reported itself. */
    otherController: boolean;
    /** The network interface the operator named, OCPP 2.0.1. */
    ocppInterface: string | null;
  };
  /** Its batch runs and has reached its group; true without a batch. */
  mayStart: boolean;
  /** Why it may not be told to change now; always null for a run an operator started by a click. */
  gate: GateClosed | null;
  /** The authority that signs now for this station. */
  authority: {
    id: string;
    trustedEverywhere: boolean;
    /** Its private key is not in the CSMS: an operator signs. */
    signsByHand: boolean;
    /** The one for stations that know only RSA. */
    rsaOnly: boolean;
  } | null;
  /** There is an authority for stations that know only RSA. */
  rsaAuthority: boolean;
  server: {
    /** The root a station needs to trust the OCPP server; null when it was not found. */
    rootFingerprint: string | null;
    /** `rootState` calls that root Proven on the station. */
    rootProven: boolean;
    /** OCPP_STATION_TLS_URL. */
    tlsUrl: string | null;
    addressProblem: AddressProblem | null;
  };
  /** The newest certificate request of this run. */
  request: {
    refusal: string | null;
    /** By an operator. */
    rejected: boolean;
    /** Nobody has signed it yet. */
    pending: boolean;
  } | null;
  /** The certificate signed for this run: the one the station used, else the newest. */
  certificate: {
    id: number;
    /** `revoked` also when its authority is no longer trusted. */
    status: 'active' | 'expired' | 'revoked';
    /** False while one that was signed by hand waits for its run to send it. */
    sent: boolean;
    /** For an RSA key of the station. */
    forRsaKey: boolean;
    sentAt: Date;
    /** The station answered Accepted. */
    confirmed: boolean;
    refused: boolean;
    refusedReason: string | null;
    /** The station signed in with it (`last_used_at`): the only proof that it works. */
    used: boolean;
    /** Security event DiscardedRenewedClientCertificate (A02.FR.29). */
    discarded: boolean;
    trustedEverywhere: boolean;
  } | null;
  /** The answer to the command this run just sent. */
  answer: CommandAnswer | null;
}

/** What is known without a run. */
export type StartFacts = Pick<InstallFacts, 'station' | 'authority' | 'server'>;

export interface InstallDecision {
  next: InstallState;
  /** Sent after the decision is stored. */
  send: InstallCommand | null;
  nextActionAt: Date | null;
  reason: InstallReason | null;
  detail: string | null;
  tries: number;
  deadlineAt: Date | null;
  restartSentAt: Date | null;
  progress: InstallProgress;
  /** Added to the progress together with `send`; a command that is not sent leaves none of it. */
  marks: InstallProgress;
  /**
   * On `failed`: the station cannot need what this run opened, so the pending profile and the
   * certificates it signed are taken back. False while the station may still use them.
   */
  takeBack: boolean;
}

/** Decides what a run does next. */
/**
 * The gateway root the run began with stands for the whole run: once another root went out nothing
 * is Proven until the next start, and the run has seen it on the station since.
 */
export function withGatewayRoot<T extends InstallFacts>({ progress }: InstallRun, facts: T): T {
  const { gatewayRoot = facts.station.gatewayRoot } = progress;
  return { ...facts, station: { ...facts.station, gatewayRoot } };
}

export function advanceInstall(run: InstallRun, stored: InstallFacts, now: Date): InstallDecision {
  const facts = withGatewayRoot(run, stored);
  const told = facts.station.pendingSecurityProfile === 3 && run.progress.switchSentAt == null;
  const from: InstallRun = told
    ? { ...run, progress: { ...run.progress, mayHoldProfile: true } }
    : run;
  const decision = withWaits(decide(from, facts, now), facts, now);
  return { ...decision, takeBack: decision.takeBack && decision.progress.mayHoldProfile !== true };
}

/** What holds for every decision: long waits give the place back, and a wait that is over is forgotten. */
export function withWaits(
  decided: InstallDecision,
  facts: InstallFacts,
  now: Date,
): InstallDecision {
  const decision = givePlaceBack(decided, facts, now);
  const { waitingSince, awaySince, ...progress } = decision.progress;
  const waits = Object.entries(waitingSince ?? {}).filter(
    ([reason]) => !waitIsOver(reason as LimitedWait, facts),
  );
  return {
    ...decision,
    progress: {
      ...progress,
      ...(waits.length > 0 ? { waitingSince: Object.fromEntries(waits) } : {}),
      ...(awaySince != null && !facts.station.online ? { awaySince } : {}),
    },
  };
}

/** Over by what the CSMS sees, not by a moment without that reason: a short disconnect ends no wait. */
function waitIsOver(reason: LimitedWait, facts: InstallFacts): boolean {
  if (reason === 'waiting_for_car') return facts.station.online && !facts.station.charging;
  if (reason === 'waiting_for_signature') return !needsSignature(facts);
  return serversReady(facts);
}

/** A request that may be signed waits for the operator. */
const needsSignature = ({ authority, request, certificate }: InstallFacts): boolean =>
  authority?.signsByHand === true && request?.pending === true && certificate?.sent !== false;

/** The web address of the chargers counts for a station that has to change to it. */
const addressProblem = ({ station, server }: StartFacts): AddressProblem | null =>
  station.securityProfile < 3 ? server.addressProblem : null;

/** Every OCPP server accepts the certificate, and the station can reach one with it. */
const serversReady = (facts: InstallFacts): boolean =>
  (facts.certificate ?? facts.authority)?.trustedEverywhere === true &&
  addressProblem(facts) == null;

/**
 * The only proof that an installation or a renewal worked, whatever became of the run: the station
 * signed in on profile 3 with the certificate of the run. An installation is also done with any
 * other certificate of the CSMS, such as that of an earlier run. Returns the certificate.
 */
export function signedInWith(
  progress: Pick<InstallProgress, 'fromProfile'>,
  { station, certificate }: ProofFacts,
): number | null {
  if (station.securityProfile !== 3) return null;
  if (certificate?.used === true) return certificate.id;
  // A renewal starts with one of them, so there it proves nothing.
  const install = (progress.fromProfile ?? 3) < 3;
  const ours = station.connectedSecurityProfile === 3 && station.connectedWithOurs;
  return install && ours ? station.connectedCertificateId : null;
}

export interface ProofFacts {
  station: Pick<
    InstallFacts['station'],
    'securityProfile' | 'connectedSecurityProfile' | 'connectedCertificateId' | 'connectedWithOurs'
  >;
  certificate: { id: number; used: boolean } | null;
}

function decide(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  if (isFinal(run.state)) return { ...stay(run, null, now), nextActionAt: null };
  // The proof ends every state, whatever answer got lost before.
  if (signedInWith(run.progress, facts) != null) {
    return { ...stay(run, null, now), next: 'done', nextActionAt: null, deadlineAt: null };
  }
  if (passed(ageFrom(run), MAX_RUN_MS, now)) {
    return fail(run, 'took_too_long', now, { takeBack: untouched(run, facts) });
  }
  switch (run.state) {
    case 'queued':
      return queued(run, facts, now);
    case 'preparing':
      return preparing(run, facts, now);
    case 'requested':
      return requested(run, facts, now);
    case 'signed':
      return signed(run, facts, now);
    case 'installed':
      return installed(run, facts, now);
    case 'switching':
      return switching(run, facts, now);
    case 'returning':
    case 'not_back':
      return returning(run, facts, now);
  }
}

export function isFinal(state: InstallState): state is 'done' | 'failed' | 'cancelled' {
  return state === 'done' || state === 'failed' || state === 'cancelled';
}

export const later = (from: Date, ms: number): Date => new Date(from.getTime() + ms);
export const passed = (since: Date | null, ms: number, now: Date): boolean =>
  since != null && now.getTime() - since.getTime() >= ms;
export const dateOf = (iso: string | undefined): Date | null =>
  iso == null ? null : new Date(iso);

/** The long limits of a run count from its change: it may have waited for weeks before. */
export const ageFrom = (run: InstallRun): Date => dateOf(run.progress.changing) ?? run.createdAt;

/** No change but the next look. */
export function stay(
  run: InstallRun,
  reason: WaitReason | 'not_back' | null,
  now: Date,
): InstallDecision {
  return {
    next: run.state,
    send: null,
    nextActionAt: later(now, reason == null ? POLL_MS : LONG_POLL_MS),
    reason,
    detail: null,
    tries: run.tries,
    deadlineAt: run.deadlineAt,
    restartSentAt: run.restartSentAt,
    progress: run.progress,
    marks: {},
    takeBack: false,
  };
}

/** A station on a lower profile that never heard of the switch cannot need the certificate. */
const untouched = (run: InstallRun, { station }: InstallFacts): boolean =>
  station.securityProfile < 3 && run.progress.prioritySent !== true;

/** Waits for a car or the OCPP servers; null once that took longer than `limitMs`. */
export function hold(
  run: InstallRun,
  reason: LimitedWait,
  limitMs: number,
  now: Date,
): InstallDecision | null {
  const { waitingSince } = run.progress;
  const since = waitingSince?.[reason] ?? now.toISOString();
  if (passed(dateOf(since), limitMs, now)) return null;
  return {
    ...stay(run, reason, now),
    progress: { ...run.progress, waitingSince: { ...waitingSince, [reason]: since } },
  };
}

const holdsPlace = ({ progress }: InstallRun): boolean =>
  progress.changing != null && progress.released == null;

/** It has a place at the gate already, or gets one now. */
export const mayChange = (run: InstallRun, facts: InstallFacts): boolean =>
  holdsPlace(run) || facts.gate == null;

/**
 * A renewal: the station reconnects with a new certificate as soon as it has it (A02.FR.08). So a
 * car, and then its turn, come before the station is asked for anything, or, with an authority that
 * signs by hand, before the certificate is sent.
 */
function holdsRenewal(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision | null {
  if (facts.station.securityProfile !== 3 || holdsPlace(run)) return null;
  if (facts.station.charging) {
    const held = hold(run, 'waiting_for_car', WAIT_FOR_CAR_MS, now);
    return held ?? fail(run, 'car_too_long', now);
  }
  return mayChange(run, facts) ? null : stay(run, 'waiting_for_turn', now);
}

/** Nothing comes back for the request by itself, so asking interrupts nobody. */
const asksOnly = ({ authority }: InstallFacts): boolean => authority?.signsByHand === true;

/** What may take long gives the place at the gate back (S8). */
const TAKES_LONG: (string | null)[] = [
  'waiting_for_car',
  'waiting_for_servers',
  'waiting_for_turn',
];
function givePlaceBack(
  decision: InstallDecision,
  { station }: InstallFacts,
  now: Date,
): InstallDecision {
  const { progress, reason, send: command } = decision;
  if (command != null || !station.online || !TAKES_LONG.includes(reason)) return decision;
  if (progress.changing == null || progress.released != null) return decision;
  return { ...decision, progress: { ...progress, released: now.toISOString() } };
}

/** The next state, looked at right away. */
export function go(run: InstallRun, next: InstallState, now: Date): InstallDecision {
  return { ...stay(run, null, now), next, nextActionAt: now, tries: 0, deadlineAt: null };
}

export function fail(
  run: InstallRun,
  reason: FailureReason | 'not_back',
  now: Date,
  options: { detail?: string | null; takeBack?: boolean } = {},
): InstallDecision {
  return {
    ...stay(run, null, now),
    next: 'failed',
    nextActionAt: null,
    deadlineAt: null,
    reason,
    detail: options.detail ?? null,
    takeBack: options.takeBack ?? false,
  };
}

/** Sends a command as its first or next try, unless an earlier try still waits. */
export function send(run: InstallRun, command: InstallCommand, now: Date): InstallDecision {
  if (run.deadlineAt != null && run.deadlineAt > now) return stay(run, null, now);
  return { ...stay(run, null, now), send: command, tries: run.tries + 1, deadlineAt: null };
}

/**
 * What an answer that is none means: the command never went out (no try), or it is tried again
 * after two minutes. Null after the third try, and for a real answer.
 */
export function waitForAnswer(
  run: InstallRun,
  answer: CommandAnswer | null,
  now: Date,
): InstallDecision | null {
  if (answer?.outcome === 'held') {
    return { ...stay(run, 'waiting_for_turn', now), tries: Math.max(0, run.tries - 1) };
  }
  if (answer?.outcome === 'offline' || answer?.outcome === 'not_sent') {
    return { ...stay(run, 'waiting_for_connection', now), tries: Math.max(0, run.tries - 1) };
  }
  if (answer?.outcome === 'no_answer' && run.tries < MAX_TRIES) {
    return { ...stay(run, null, now), deadlineAt: later(now, RETRY_WAIT_MS) };
  }
  return null;
}

/** Waits without a time limit of its own; a station that is offline for 30 days ends the run. */
export function offline(run: InstallRun, now: Date): InstallDecision {
  if (passed(ageFrom(run), WAIT_FOR_CONNECTION_MS, now)) {
    return fail(run, 'offline_too_long', now);
  }
  return stay(run, 'waiting_for_connection', now);
}

export function queued(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  if (!facts.mayStart) return stay(run, 'waiting_for_group', now);
  return facts.station.online ? go(run, 'preparing', now) : offline(run, now);
}

/**
 * Nobody recorded how the station connects, as before the update that brought `connected_tls`: a
 * gateway may stand before the server or not. Its next connection says so, until then it gets no root.
 */
export const connectionUnknown = ({ station }: InstallFacts): boolean =>
  station.securityProfile === 2 && station.connectedTls == null;

/** Something before the OCPP server ends the encryption of the station. */
export const behindGateway = (station: InstallFacts['station']): boolean =>
  station.securityProfile === 2 && station.connectedTls === false;

/** It changes its connection by itself once it is told to, keeps its address, and cannot be told back. */
const switchesItself = (station: InstallFacts['station']): boolean =>
  station.protocol === 'ocpp1.6' || station.controller;

/** Why a run cannot start, known without asking the station. */
function obstacle({ station, authority, server }: StartFacts): FailureReason | null {
  if (station.blocked) return 'blocked';
  // The authority never signs on security profile 0 (S4).
  if (station.securityProfile < 1) return 'no_credentials';
  if (station.behindController) return 'behind_controller';
  if (station.controllerNotReady) return 'controller_not_ready';
  if (station.otherController) return 'other_controller';
  // The switch would replace it: an operator told the station to use security profile 2.
  if (station.pendingSecurityProfile != null && station.pendingSecurityProfile !== 3) {
    return 'profile_change_pending';
  }
  if (station.nameProblem != null) return 'name_not_allowed';
  if (authority == null) return 'no_authority';
  if (station.securityProfile < 3) {
    if (station.protocol === 'ocpp2.0.1' && station.ocppInterface == null) {
      return 'interface_required';
    }
    // The security whitepaper lets it change from 1 to 3 (A05.FR.05), but has no command for the
    // address of the server, and going back after a failed connection is only a SHOULD (A05.FR.08):
    // a charger that knows no address for TLS could be lost (S2). On profile 2 it has shown one.
    if (station.protocol === 'ocpp1.6' && station.securityProfile === 1) {
      return 'address_not_encrypted';
    }
    // It trusts what stands before the OCPP server by its built-in roots, and the first root the
    // CSMS installs may replace those: its old way in would be gone (S2). A 1.6 station keeps the
    // address of the gateway on profile 3 too, where its certificate reaches nobody.
    if (behindGateway(station) && (switchesItself(station) || station.gatewayRoot == null)) {
      return 'gateway_ends_encryption';
    }
    const keepsAddress = station.securityProfile === 2 && station.connectedTls === true;
    if (!keepsAddress && server.tlsUrl == null) return 'tls_address_missing';
  }
  return null;
}

/**
 * What keeps a run from starting now: the page of a charger, the preview of a batch and the
 * automatic renewal ask this one function. The network interface is not part of it, because the
 * start asks for it. An open run waits for some of it instead (`serversReady`), because a change of
 * the server certificate looks the same for a minute.
 */
export function startObstacle(facts: StartFacts): FailureReason | null {
  const { station } = facts;
  const problem = obstacle({
    ...facts,
    station: { ...station, ocppInterface: station.ocppInterface ?? 'Any' },
  });
  if (problem != null) return problem;
  const address = addressProblem(facts);
  if (address != null) return address;
  return facts.server.rootFingerprint == null && !renewsWithoutRoot(facts)
    ? 'server_root_unknown'
    : null;
}

/**
 * A station that signed in on profile 3 trusts the server. With an unknown root of the server its
 * renewal leaves out the root of a new authority (`prepareNext`), and the station decides.
 */
const renewsWithoutRoot = ({ station }: StartFacts): boolean =>
  station.securityProfile === 3 && station.connectedTls === true;

/**
 * Whether an operator may still cancel: nothing told the station to change yet. The page reads the
 * same. A renewal that asked for the certificate goes on, so that its station stays in sight.
 */
export function cancellable(run: Pick<InstallRun, 'state' | 'progress'>): boolean {
  return endable(run) && run.progress.changing == null;
}

/**
 * What Revoke Certificate makes of an open run. `ends`: at once, the station was not told to use
 * security profile 3. `ends_after_root`: it stays open only until the station has the root of its
 * connection back, and asks for no certificate any more (`progress.endsWith`). `goes_on`: it sent the
 * switch already, and ends by itself once the old way in is written back.
 */
export function onRevocation(
  run: Pick<InstallRun, 'state' | 'progress'>,
): 'ends' | 'ends_after_root' | 'goes_on' {
  if (run.progress.owesRoot === true) return 'ends_after_root';
  return endable(run) ? 'ends' : 'goes_on';
}

function endable({ state, progress }: Pick<InstallRun, 'state' | 'progress'>): boolean {
  const early = ['queued', 'preparing', 'requested', 'signed', 'installed', 'switching'];
  return early.includes(state) && progress.prioritySent !== true && progress.owesRoot !== true;
}

/**
 * The same before the switch: a station may have joined a Local Controller or lost its address
 * since the start. Its certificate is signed, so the authority and the name count no more.
 */
function obstacleBeforeSwitch(facts: InstallFacts): FailureReason | null {
  const problem = obstacle(facts);
  return problem === 'no_authority' || problem === 'name_not_allowed' ? null : problem;
}

/** The progress as far as it is about the authority and the server root of now. */
function currentProgress(run: InstallRun, facts: InstallFacts): InstallProgress {
  const { progress } = run;
  const authorityId = facts.authority?.id;
  const { rootFingerprint } = facts.server;
  if (progress.authorityId === authorityId && progress.serverRootFingerprint === rootFingerprint) {
    return progress;
  }
  const next: InstallProgress = { ...progress, serverRootFingerprint: rootFingerprint };
  // What it learned about the roots is about the old ones.
  delete next.authorityId;
  delete next.serverRootSent;
  delete next.givenBack;
  delete next.authorityRootSent;
  delete next.serverRoot;
  delete next.authorityRoot;
  return authorityId == null ? next : { ...next, authorityId };
}

function preparing(before: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { station } = facts;
  if (!station.online || connectionUnknown(facts)) return offline(before, now);
  if (before.progress.owesRoot === true) {
    const decision = prepare(before, facts, now);
    // With its root back it is looked at like any other one: a car may have come, or an obstacle.
    if (decision.next !== 'requested') return decision;
    return go({ ...before, progress: decision.progress }, 'preparing', now);
  }
  const problem = obstacle(facts);
  if (problem != null) return fail(before, problem, now, { detail: station.nameProblem });
  // Before anything goes to it: a batch may be paused for days.
  const waits = asksOnly(facts) ? null : holdsRenewal(before, facts, now);
  if (waits != null) return waits;
  // Asking earlier would get a certificate that some process refuses (S1).
  if (!serversReady({ ...facts, certificate: null })) {
    const held = hold(before, 'waiting_for_servers', WAIT_FOR_SERVERS_MS, now);
    return held ?? fail(before, addressProblem(facts) ?? 'servers_not_ready', now);
  }
  return prepare(before, facts, now);
}

function prepare(before: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { answer } = facts;
  const progress = currentProgress(before, facts);
  let run: InstallRun = withoutUnsent({ ...before, progress }, answer);
  if (answer == null && progress !== before.progress && before.progress.authorityId != null) {
    run = { ...run, tries: 0, deadlineAt: null };
  }
  const waiting = waitForAnswer(run, answer, now);
  if (waiting != null) return waiting;
  if (answer?.command === 'install_authority_root' && answer.outcome === 'refused') {
    const withRsa = tryRsa(run, facts, now);
    if (withRsa != null) return withRsa;
  }
  const rooted = learnRoot(run, answer, now);
  if ('next' in rooted) return rooted;
  if (rooted !== run) {
    run = rooted;
  } else if (answer != null) {
    if (answer.outcome === 'no_answer' && !owesUnseen(run, answer)) {
      return fail(run, 'no_answer', now);
    }
    const learned = learn(run.progress, answer);
    if ('failure' in learned) return fail(run, learned.failure, now, { detail: answer.detail });
    run = { ...run, ...triesAfter(run), deadlineAt: null, progress: learned.progress };
  }
  return prepareNext(run, facts, now);
}

/**
 * A station that knows only RSA cannot check anything an ECDSA authority signed (A00.FR.422): once
 * more from the roots on, with the authority for such stations. Null without one, and the second time.
 */
function tryRsa(
  run: InstallRun,
  { authority, rsaAuthority }: InstallFacts,
  now: Date,
): InstallDecision | null {
  if (!rsaAuthority || authority == null || authority.rsaOnly) return null;
  return go({ ...run, progress: { ...run.progress, rsaAuthority: true } }, 'preparing', now);
}

/** What an answer adds to the progress. */
function learn(
  progress: InstallProgress,
  answer: CommandAnswer,
): { progress: InstallProgress } | { failure: FailureReason } {
  const accepted = answer.outcome === 'accepted';
  switch (answer.command) {
    case 'check_support':
      if (answer.otherServer === true) return { failure: 'other_server' };
      if (!accepted || answer.support == null) return { failure: 'not_supported' };
      return { progress: { ...progress, support: answer.support } };
    case 'set_organization':
      // The certificate carries the organization of the authority either way (A00.FR.509).
      return { progress: { ...progress, organization: true } };
    default:
      return { progress };
  }
}

const ROOTS = {
  server: { sent: 'serverRootSent', refused: 'server_root_refused', gone: 'server_root_not_kept' },
  authority: {
    sent: 'authorityRootSent',
    refused: 'authority_root_refused',
    gone: 'authority_root_not_kept',
  },
  next: { sent: 'nextRootSent', refused: 'next_root_refused', gone: 'next_root_not_kept' },
  gateway: {
    sent: 'gatewayRootSent',
    refused: 'gateway_ends_encryption',
    gone: 'gateway_ends_encryption',
  },
} as const satisfies Record<
  RootName,
  { sent: keyof InstallProgress; refused: FailureReason; gone: FailureReason }
>;
const ROOT_NAMES = Object.keys(ROOTS) as RootName[];

/** Goes on once the station has the root of its connection, and ends then with this reason. */
const endWith = (
  run: InstallRun,
  reason: FailureReason,
  now: Date,
): InstallDecision | InstallRun =>
  run.progress.owesRoot === true
    ? {
        ...run,
        tries: 0,
        deadlineAt: null,
        progress: { ...run.progress, endsWith: run.progress.endsWith ?? reason },
      }
    : fail(run, reason, now);

/** The command never went out, so the station did not get another root by it. */
export function withoutUnsent(run: InstallRun, answer: CommandAnswer | null): InstallRun {
  const unsent = ['held', 'offline', 'not_sent'].includes(answer?.outcome ?? '');
  const { owesRoot, ...progress } = run.progress;
  if (!unsent || owesRoot == null) return run;
  const others = ROOT_NAMES.filter((name) => name !== 'gateway' && progress[ROOTS[name].sent]);
  const present = progress.gatewayRoot == null ? 'server' : null;
  return others.some((name) => name !== present) ? run : { ...run, progress };
}

/**
 * What the answer to a root adds, else the same run. One without an answer counts as sent: the
 * station may have it, and have thrown another one away for it.
 */
export function learnRoot(
  run: InstallRun,
  answer: CommandAnswer | null,
  now: Date,
): InstallDecision | InstallRun {
  const name = ROOT_NAMES.find((one) => answer?.command === `install_${one}_root`);
  if (answer == null || name == null) return run;
  const { sent, refused } = ROOTS[name];
  const { progress } = run;
  const present = name === 'gateway' || (name === 'server' && progress.gatewayRoot == null);
  if (present && progress.owesRoot === true && answer.outcome !== 'accepted') {
    // Without it the station is out of service at its next connection: nothing else counts.
    return run.tries < PRESENT_ROOT_TRIES
      ? { ...stay(run, null, now), deadlineAt: later(now, RETRY_WAIT_MS) }
      : fail(run, progress.endsWith ?? refused, now, { detail: answer.detail });
  }
  if (answer.outcome !== 'accepted' && answer.outcome !== 'no_answer') {
    const ends = endWith(run, refused, now);
    return 'next' in ends ? { ...ends, detail: answer.detail } : ends;
  }
  const learned: InstallProgress = { ...progress, [sent]: true };
  // One that lists its roots has to be seen with it; for the others it went out last.
  if (present && progress.owesRoot === true) {
    if (progress.support?.listsRoots === false) delete learned.owesRoot;
    else learned.givenBack = true;
  }
  return { ...run, tries: 0, deadlineAt: null, progress: learned };
}

/** It does not say whether it still has the root of its connection, so that one goes out blindly. */
export const owesUnseen = ({ progress }: InstallRun, answer: CommandAnswer): boolean =>
  progress.owesRoot === true && answer.command === 'check_roots';

/** The tries to give that root back go on counting over the questions between them. */
export const triesAfter = ({ progress, tries }: InstallRun): { tries: number } => ({
  tries: progress.owesRoot === true ? tries : 0,
});

/** Nobody can say now which root the station needs back: the servers show different ones. */
export const waitsForServerRoot = ({ progress }: InstallRun, { server }: InstallFacts): boolean =>
  progress.owesRoot === true && progress.gatewayRoot == null && server.rootFingerprint == null;

/**
 * Brings the roots of a plan to the station (`nextRoot`): the next command or the end of the run, or
 * the run with every root in its place.
 */
export function arrangeRoots(
  run: InstallRun,
  { answer }: InstallFacts,
  plan: RootPlan,
  now: Date,
): InstallDecision | InstallRun {
  const roots = answer?.command === 'check_roots' ? answer.roots : undefined;
  const listed = roots == null ? null : ROOT_NAMES.filter((name) => roots[name] === true);
  // It listed its roots until now, and does not any more.
  const silent = answer?.command === 'check_roots' && answer.outcome === 'no_answer';
  const lists = plan.lists && !silent && roots?.listed !== false;
  const unseen = !lists && plan.present === 'gateway';
  const progress: InstallProgress = {
    ...run.progress,
    ...(unseen ? { endsWith: run.progress.endsWith ?? 'gateway_root_unseen' } : {}),
    ...(run.progress.support == null
      ? {}
      : { support: { ...run.progress.support, listsRoots: lists } }),
  };
  // It ends with a reason, and only the present root is still missing.
  const adds =
    progress.endsWith == null
      ? plan.adds
      : plan.adds.filter((name) => progress[ROOTS[name].sent] === true);
  const sent = ROOT_NAMES.filter((name) => progress[ROOTS[name].sent] === true);
  const step = nextRoot(
    { ...plan, adds, lists },
    { sent, givenBack: progress.givenBack === true, owes: progress.owesRoot === true },
    listed,
  );
  const has = plan.present != null && listed?.includes(plan.present) === true;
  const settled = ({ owesRoot, ...rest }: InstallProgress): InstallProgress =>
    has || step.do === 'settled' ? rest : { ...rest, ...(owesRoot == null ? {} : { owesRoot }) };
  const kept = { ...run, progress: settled(progress) };
  const ends = progress.endsWith;
  switch (step.do) {
    case 'ask':
      return send(run, 'check_roots', now);
    case 'settled':
      return ends == null ? kept : fail(kept, ends, now);
    case 'fail': {
      if (step.why === 'newest_only') return fail(kept, ends ?? 'newest_root_only', now);
      return fail(kept, ends ?? ROOTS[step.root].gone, now);
    }
    case 'give_back':
    case 'install': {
      const other = step.root !== plan.present && plan.present != null;
      const decision = send(kept, `install_${step.root}_root`, now);
      if (decision.send == null) return decision;
      return {
        ...decision,
        marks: {
          ...decision.marks,
          ...(other ? { owesRoot: true } : {}),
        },
      };
    }
  }
}

/** The roots a certificate installation or renewal needs. */
function rootPlan(run: InstallRun, facts: InstallFacts): RootPlan | FailureReason {
  const { station, server } = facts;
  const { progress } = run;
  const oneRootOnly = progress.support?.oneRootOnly === true;
  const lists = progress.support?.listsRoots === true;
  if (progress.gatewayRoot != null) {
    if (!lists && progress.owesRoot !== true) return 'gateway_root_unseen';
    return {
      present: 'gateway',
      presentProven: true,
      adds: oneRootOnly ? ['server'] : ['server', 'authority'],
      lists,
    };
  }
  // With an unknown root of the server the station gets no other one (S11). It needs none when it is
  // connected over TLS and has the authority already; a renewal lets it decide.
  if (server.rootFingerprint == null) {
    const roots = facts.answer?.command === 'check_roots' ? facts.answer.roots : undefined;
    const goesOn =
      station.connectedTls === true &&
      (oneRootOnly || roots?.authority === true || (lists && roots == null));
    return goesOn || renewsWithoutRoot(facts)
      ? { present: null, presentProven: true, adds: [], lists }
      : 'server_root_unknown';
  }
  // A second root is refused there, or would block the root of the server (M05.FR.09 to 13).
  return {
    present: 'server',
    presentProven: server.rootProven && station.connectedTls === true,
    adds: oneRootOnly ? [] : ['authority'],
    lists,
  };
}

/** The first step of the preparation that is not done, or the request for the certificate. */
function prepareNext(before: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  if (before.progress.support == null) return send(before, 'check_support', now);
  if (before.progress.organization == null) return send(before, 'set_organization', now);
  const gatewayRoot = before.progress.gatewayRoot ?? facts.station.gatewayRoot;
  const run: InstallRun =
    gatewayRoot != null && behindGateway(facts.station)
      ? { ...before, progress: { ...before.progress, gatewayRoot } }
      : before;
  if (waitsForServerRoot(run, facts)) return stay(run, 'waiting_for_servers', now);
  const plan = rootPlan(run, facts);
  if (typeof plan === 'string') return fail(run, plan, now);
  const arranged = arrangeRoots(run, facts, plan, now);
  if ('next' in arranged) return arranged;
  const roots = facts.answer?.command === 'check_roots' ? facts.answer.roots : undefined;
  const proof = (listed: boolean | undefined): RootProof =>
    listed === true ? 'listed' : 'accepted';
  const { support } = run.progress;
  return {
    ...send({ ...arranged, tries: 0, deadlineAt: null }, 'request_certificate', now),
    next: 'requested',
    progress: {
      ...arranged.progress,
      serverRoot:
        plan.presentProven && roots?.server !== true && arranged.progress.serverRootSent !== true
          ? 'connection'
          : proof(roots?.server),
      authorityRoot:
        support?.oneRootOnly === true
          ? 'one_root_only'
          : plan.present == null && roots?.authority !== true
            ? 'server_root_unknown'
            : proof(roots?.authority),
    },
  };
}

function requested(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { station, certificate, request, answer } = facts;
  const { unclearCertificateId, refusedCertificateId } = run.progress;
  if (
    certificate != null &&
    certificate.id !== unclearCertificateId &&
    certificate.id !== refusedCertificateId
  ) {
    return {
      ...stay(run, null, now),
      next: 'signed',
      nextActionAt: now,
      // The OCPP server sent it once, right after it signed. One signed by hand the run sends.
      tries: certificate.sent ? 1 : 0,
      deadlineAt: certificate.sent ? later(now, RETRY_WAIT_MS) : null,
    };
  }
  if (request?.rejected === true) return fail(run, 'request_rejected', now);
  if (request?.refusal != null) {
    return fail(run, 'request_refused', now, { detail: request.refusal });
  }
  if (!station.online) return offline(run, now);
  const problem = obstacle(facts);
  if (problem != null) return fail(run, problem, now, { detail: station.nameProblem });
  const waits = asksOnly(facts) ? null : holdsRenewal(run, facts, now);
  if (waits != null) return waits;
  if (currentProgress(run, facts) !== run.progress) {
    return preparing({ ...run, state: 'preparing', tries: 0, deadlineAt: null }, facts, now);
  }
  if (needsSignature(facts)) {
    const held = hold(run, 'waiting_for_signature', WAIT_FOR_SIGNATURE_MS, now);
    return held ?? fail(run, 'not_signed', now);
  }
  if (answer?.outcome === 'refused') {
    return fail(run, 'trigger_refused', now, { detail: answer.detail });
  }
  if (answer?.outcome === 'not_supported') {
    return fail(run, 'not_supported', now, { detail: answer.detail });
  }
  if (answer?.outcome === 'accepted') {
    return { ...stay(run, null, now), deadlineAt: later(now, REQUEST_WAIT_MS) };
  }
  const waiting = waitForAnswer(run, answer, now);
  if (waiting != null) return waiting;
  if (run.deadlineAt != null && run.deadlineAt > now) return stay(run, null, now);
  // The third trigger without an answer waits like an accepted one: its request may still come.
  if (answer != null) return { ...stay(run, null, now), deadlineAt: later(now, RETRY_WAIT_MS) };
  if (run.tries >= MAX_TRIES) return fail(run, 'no_request', now);
  return send(run, 'request_certificate', now);
}

function signed(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { station, certificate, answer } = facts;
  if (certificate == null) return stay(run, null, now);
  if (certificate.status !== 'active' && !certificate.refused) return withdrawn(run, facts, now);
  if (certificate.confirmed || answer?.outcome === 'accepted') return go(run, 'installed', now);
  if (certificate.refused) {
    // Two triggers make two requests, and the station takes only the certificate of the last one.
    if (!passed(run.stateSince, REFUSAL_WAIT_MS, now)) {
      return { ...stay(run, null, now), nextActionAt: later(run.stateSince, REFUSAL_WAIT_MS) };
    }
    const withRsa = certificate.forRsaKey ? tryRsa(run, facts, now) : null;
    if (withRsa != null) {
      const progress = { ...withRsa.progress, refusedCertificateId: certificate.id };
      return { ...withRsa, progress };
    }
    // Without the root of the authority the station cannot check the certificate (A02.FR.06).
    const { authorityRoot: root } = run.progress;
    const withoutRoot = root === 'one_root_only' || root === 'server_root_unknown';
    return fail(run, withoutRoot ? root : 'certificate_refused', now, {
      detail: certificate.refusedReason,
      // It may hold the one before, whose repeat it refused.
      takeBack: run.progress.unclearCertificateId == null,
    });
  }
  if (!station.online) return offline(run, now);
  if (answer?.outcome === 'offline' || answer?.outcome === 'not_sent') {
    return { ...stay(run, 'waiting_for_connection', now), tries: Math.max(0, run.tries - 1) };
  }
  if (answer?.outcome === 'held') return waitForAnswer(run, answer, now) ?? stay(run, null, now);
  if (!certificate.sent && answer == null) return sendFirst(run, facts, now);
  // A refused repeat proves nothing: the station may have installed the first one. A new request
  // settles it, and both certificates stay accepted.
  if (answer?.outcome === 'refused' && run.progress.unclearCertificateId == null) {
    return {
      ...send({ ...run, tries: 0, deadlineAt: null }, 'request_certificate', now),
      next: 'requested',
      progress: { ...run.progress, unclearCertificateId: certificate.id },
    };
  }
  if (answer != null) return { ...stay(run, null, now), deadlineAt: later(now, RETRY_WAIT_MS) };
  if (run.deadlineAt != null && run.deadlineAt > now) return stay(run, null, now);
  // The station may hold it without having answered: it stays accepted (S3).
  if (run.tries >= MAX_TRIES) return fail(run, 'no_answer', now);
  return send(run, 'send_certificate', now);
}

/** A certificate signed by hand goes out for the first time: a renewing station changes to it at once. */
function sendFirst(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  if (!serversReady(facts)) {
    const held = hold(run, 'waiting_for_servers', WAIT_FOR_SERVERS_MS, now);
    return held ?? fail(run, addressProblem(facts) ?? 'servers_not_ready', now, { takeBack: true });
  }
  const waits = holdsRenewal(run, facts, now);
  if (waits != null) return waits;
  return {
    ...send(run, 'send_certificate', now),
    marks: { certificateSentAt: now.toISOString() },
  };
}

/** Somebody took the certificate back, or its authority is gone, before the switch. */
function withdrawn(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  return fail(run, 'certificate_revoked', now, { takeBack: untouched(run, facts) });
}

/** What holds a switch or a restart back, asked before each of them (S1, S7). */
function holdsBack(facts: InstallFacts): LimitedWait | 'waiting_for_connection' | null {
  const { station, certificate } = facts;
  if (!station.online) return 'waiting_for_connection';
  if (certificate == null || !serversReady(facts)) return 'waiting_for_servers';
  return station.charging ? 'waiting_for_car' : null;
}

function installed(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  if (facts.certificate?.status !== 'active') return withdrawn(run, facts, now);
  if (facts.station.securityProfile === 3) return watchReturn(run, now);
  const problem = obstacleBeforeSwitch(facts);
  if (problem != null) return fail(run, problem, now, { takeBack: true });
  const held = heldBeforeSwitch(run, facts, now);
  if (held != null) return held;
  if (!mayChange(run, facts)) return stay(run, 'waiting_for_turn', now);
  // Commands into that reconnection get lost, and it would look like a return after the restart.
  const { connectedAt } = facts.station;
  const sentAt = dateOf(run.progress.certificateSentAt) ?? facts.certificate.sentAt;
  const reconnected = connectedAt != null && connectedAt > sentAt;
  if (!reconnected && !passed(run.stateSince, RECONNECT_WAIT_MS, now)) return stay(run, null, now);
  return sendSwitch({ ...run, tries: 0, deadlineAt: null }, now);
}

function heldBeforeSwitch(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision | null {
  const reason = holdsBack(facts);
  if (reason == null) return null;
  if (reason === 'waiting_for_connection') return offline(run, now);
  const servers = reason === 'waiting_for_servers';
  return (
    hold(run, reason, servers ? WAIT_FOR_SERVERS_MS : WAIT_FOR_CAR_MS, now) ??
    fail(run, servers ? (addressProblem(facts) ?? 'servers_not_ready') : 'car_too_long', now, {
      takeBack: untouched(run, facts),
    })
  );
}

function sendSwitch(run: InstallRun, now: Date): InstallDecision {
  const decision = send(run, 'switch_profile', now);
  if (decision.send == null) return decision;
  return {
    ...decision,
    next: 'switching',
    marks: {
      switchSentAt: now.toISOString(),
      ...(run.progress.prioritySent === true || run.progress.mayHoldProfile === true
        ? { switchUnclear: true }
        : {}),
    },
  };
}

/** From now on only the connection counts. */
function watchReturn(run: InstallRun, now: Date): InstallDecision {
  return {
    ...go(run, 'returning', now),
    nextActionAt: later(now, POLL_MS),
    deadlineAt: later(now, RENEWAL_RECONNECT_MS),
  };
}

/** Until the station has accepted the switch, or may have. */
function switching(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { station, certificate, answer } = facts;
  const { progress } = run;
  if (progress.switched === true || progress.leaving != null) return afterSwitch(run, facts, now);

  if (answer?.command === 'switch_profile') {
    const waiting = waitForAnswer(run, answer, now);
    if (waiting != null) return waiting;
    if (answer.outcome === 'no_answer') {
      // It may hold the new profile and switch at its next start: then both ways stay open.
      return fail(run, 'no_answer', now, { takeBack: progress.prioritySent !== true });
    }
    // A05.FR.01: a station refuses a profile it was given already.
    if (answer.outcome !== 'accepted' && progress.switchUnclear !== true) {
      return fail(run, 'profile_refused', now, { detail: answer.detail, takeBack: true });
    }
    const switched: InstallRun = {
      ...run,
      // It disconnects and reconnects by itself (1.6: A05.FR.06).
      ...(switchesItself(station) ? { state: 'returning', stateSince: now } : {}),
      tries: 0,
      deadlineAt: null,
      progress: { ...progress, prioritySent: true, switched: true },
    };
    return afterSwitch(switched, { ...facts, answer: null }, now);
  }

  // The worker that sent it stopped before the answer. The station may be in the middle.
  if (progress.prioritySent === true) {
    if (!station.online || certificate?.status !== 'active') return afterSwitch(run, facts, now);
    const reason = holdsBack(facts);
    if (reason != null) return holdAfterSwitch(run, facts, reason, now);
    return mayChange(run, facts) ? sendSwitch(run, now) : stay(run, 'waiting_for_turn', now);
  }
  if (certificate?.status !== 'active') return withdrawn(run, facts, now);
  const problem = obstacleBeforeSwitch(facts);
  if (problem != null) return fail(run, problem, now, { takeBack: true });
  const held = heldBeforeSwitch(run, facts, now);
  if (held != null) return held;
  return mayChange(run, facts) ? sendSwitch(run, now) : stay(run, 'waiting_for_turn', now);
}

/** The same waits once the station may know profile 3: shorter, and the old list is written back. */
function holdAfterSwitch(
  run: InstallRun,
  facts: InstallFacts,
  reason: LimitedWait | 'waiting_for_connection',
  now: Date,
): InstallDecision {
  if (reason === 'waiting_for_connection') return away(run, now);
  const servers = reason === 'waiting_for_servers';
  const limit = servers ? WAIT_FOR_SERVERS_SWITCHED_MS : WAIT_FOR_CAR_SWITCHED_MS;
  return (
    hold(run, reason, limit, now) ??
    leave(run, facts, servers ? 'servers_not_ready' : 'car_too_long', now)
  );
}

/**
 * The station may hold profile 3: it uses it now, at its next start, or never. Every way in stays
 * open until the connection shows which.
 */
function afterSwitch(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { station, certificate, answer } = facts;
  const { progress } = run;
  if (!station.online) return away(run, now);
  if (station.securityProfile === 3) {
    // Not with the certificate of this run, or it would be done.
    if (station.connectedSecurityProfile !== 3) return stay(run, null, now);
    if (!passed(station.connectedAt, SETTLED_AFTER_MS, now)) return stay(run, null, now);
    return fail(run, 'other_certificate', now);
  }
  if (progress.leaving != null) return leave(run, facts, progress.leaving, now);
  if (certificate?.status !== 'active') return leave(run, facts, 'certificate_revoked', now);
  if (station.pendingSecurityProfile !== 3) return leave(run, facts, 'switch_cancelled', now);

  if (answer?.command === 'restart') return afterRestart(run, facts, answer, now);
  // A car keeps charging through all of this; nothing is decided or sent before it left.
  if (station.charging) return holdAfterSwitch(run, facts, 'waiting_for_car', now);

  const sentAt = run.restartSentAt;
  const since = sentAt ?? dateOf(progress.switchSentAt);
  const reconnected = since != null && station.connectedAt != null && station.connectedAt > since;
  if (reconnected && !passed(station.connectedAt, SETTLED_AFTER_MS, now)) {
    return stay(run, null, now);
  }
  if (sentAt == null) {
    // A 1.6 station reconnects by itself (A05.FR.06). On the old profile again, or not at all, it
    // may wait for its next start.
    const itself = switchesItself(station) && !reconnected;
    if (itself && !passed(since, RESTART_AGAIN_AFTER_MS, now)) return stay(run, null, now);
    // Its chargers would lose their controller for a restart that changes nothing.
    if (station.controller) {
      return leave(run, facts, reconnected ? 'back_on_old_profile' : 'restart_ignored', now);
    }
    return restart(run, facts, now);
  }
  if (reconnected) {
    // Without its answer the restart may never have arrived, and this was the network only.
    if (progress.restartAccepted === true) return leave(run, facts, 'back_on_old_profile', now);
    return restart(run, facts, now);
  }
  if ((progress.restarts ?? 0) < 2) {
    if (!passed(sentAt, RESTART_AGAIN_AFTER_MS, now)) return stay(run, null, now);
    return restart(run, facts, now);
  }
  if (!passed(sentAt, NOT_BACK_AFTER_MS, now)) return stay(run, null, now);
  return leave(run, facts, 'restart_ignored', now);
}

/** The restart is noted before it goes out, so it is never sent a second time blindly. */
function restart(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const reason = holdsBack(facts);
  if (reason != null) return holdAfterSwitch(run, facts, reason, now);
  const restarts = run.progress.restarts ?? 0;
  if (restarts >= MAX_RESTARTS) return leave(run, facts, 'restart_ignored', now);
  if (!mayChange(run, facts)) return stay(run, 'waiting_for_turn', now);
  const decision = send(run, 'restart', now);
  if (decision.send == null) return decision;
  return {
    ...decision,
    next: 'returning',
    restartSentAt: now,
    marks: { restarts: restarts + 1, restartAccepted: false },
  };
}

function afterRestart(
  run: InstallRun,
  facts: InstallFacts,
  answer: CommandAnswer,
  now: Date,
): InstallDecision {
  const { progress } = run;
  const restarts = Math.max(0, (progress.restarts ?? 1) - 1);
  switch (answer.outcome) {
    case 'accepted':
      return {
        ...stay(run, null, now),
        tries: 0,
        progress: { ...progress, restartAccepted: true },
      };
    case 'no_answer':
      return { ...stay(run, null, now), tries: 0 };
    case 'held':
    case 'offline':
    case 'not_sent':
      return {
        ...stay(
          run,
          answer.outcome === 'held' ? 'waiting_for_turn' : 'waiting_for_connection',
          now,
        ),
        tries: Math.max(0, run.tries - 1),
        restartSentAt: null,
        progress: { ...progress, restarts },
      };
    default:
      if (run.tries >= MAX_TRIES) return leave(run, facts, 'restart_refused', now);
      return {
        ...stay(run, null, now),
        restartSentAt: null,
        deadlineAt: later(now, RETRY_WAIT_MS),
        progress: { ...progress, restarts },
      };
  }
}

/**
 * Gives up. A 2.x station gets its old priority list again: once it accepted that, it cannot need
 * what this run opened. A 1.6 station cannot be told, and may still use profile 3 at a later
 * start, so everything stays open for it.
 */
function leave(
  run: InstallRun,
  { station, answer }: InstallFacts,
  leaving: LeavingReason,
  now: Date,
): InstallDecision {
  if (switchesItself(station)) return fail(run, leaving, now);
  const first = run.progress.leaving == null;
  if (!first && answer?.command === 'restore_profile') {
    if (answer.outcome === 'accepted') {
      const back: InstallRun = { ...run, progress: { ...run.progress, oldListBack: true } };
      return fail(back, leaving, now, { takeBack: true });
    }
    const waiting = waitForAnswer(run, answer, now);
    return waiting ?? fail(run, leaving, now, { detail: answer.detail });
  }
  const from = {
    ...run,
    ...(first ? { tries: 0, deadlineAt: null } : {}),
    progress: { ...run.progress, leaving },
  };
  return send(from, 'restore_profile', now);
}

function returning(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { switchSentAt } = run.progress;
  // Online again after it was missing: the state says so.
  const back = facts.station.online && run.state === 'not_back';
  const from = back ? { ...run, state: 'returning' as const, stateSince: now } : run;
  return switchSentAt == null ? renewed(from, facts, now) : afterSwitch(from, facts, now);
}

/** Absent for 15 minutes is Not Back Online; the run waits on for 7 days. */
export function away(run: InstallRun, now: Date): InstallDecision {
  if (run.state === 'not_back') {
    if (passed(run.stateSince, WAIT_FOR_RETURN_MS, now)) {
      return fail(run, run.progress.leaving ?? 'not_back', now);
    }
    return stay(run, 'not_back', now);
  }
  const awaySince = run.progress.awaySince ?? now.toISOString();
  const gone = passed(dateOf(awaySince), NOT_BACK_AFTER_MS, now);
  return {
    ...stay(run, gone ? 'not_back' : null, now),
    next: gone ? 'not_back' : 'returning',
    deadlineAt: gone ? null : run.deadlineAt,
    progress: { ...run.progress, awaySince },
  };
}

/** A renewal on profile 3: the station reconnects by itself (A02.FR.08). */
function renewed(run: InstallRun, facts: InstallFacts, now: Date): InstallDecision {
  const { station, certificate, answer } = facts;
  // It tells the CSMS that it threw the new certificate away (A02.FR.29).
  if (certificate?.discarded === true) {
    return fail(run, 'back_on_old_certificate', now, { takeBack: true });
  }
  if (certificate?.status !== 'active') return withdrawn(run, facts, now);
  if (!station.online) return away(run, now);
  if (station.charging) {
    const held = hold(run, 'waiting_for_car', WAIT_FOR_CAR_MS, now);
    return held ?? fail(run, 'car_too_long', now);
  }
  // A car came, or the gate had closed: nothing was closed.
  const kept = answer?.outcome === 'held' || answer?.outcome === 'not_sent';
  const closedAt = kept ? null : dateOf(run.progress.closedAt);
  if (closedAt == null) {
    if (kept || !mayChange(run, facts)) {
      const progress = { ...run.progress };
      delete progress.closedAt;
      return { ...stay({ ...run, progress }, 'waiting_for_turn', now), deadlineAt: null };
    }
    if (run.deadlineAt != null && run.deadlineAt > now) return stay(run, null, now);
    return {
      ...stay(run, null, now),
      send: 'close_connection',
      deadlineAt: later(now, NOT_BACK_AFTER_MS),
      marks: { closedAt: now.toISOString() },
    };
  }
  // On the old certificate. It may still use the new one at its next start, so both stay accepted.
  const cameBack = station.connectedAt != null && station.connectedAt > closedAt;
  const since = cameBack ? station.connectedAt : closedAt;
  if (passed(since, cameBack ? SETTLED_AFTER_MS : NOT_BACK_AFTER_MS, now)) {
    return fail(run, 'back_on_old_certificate', now);
  }
  return stay(run, null, now);
}
