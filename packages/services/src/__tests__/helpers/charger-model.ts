// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A small model of one charger, the CSMS rows about it and a network that loses messages, driven
// by a seeded random order of events around `advanceInstall`
// (certificate-install-walk.test.ts). It knows what the charger really holds, which the run only
// believes, so it can ask after each event: could the charger sign in now, and after a power loss?

import {
  MAX_RUN_MS,
  NOT_BACK_AFTER_MS,
  advanceInstall,
  signedInWith,
} from '../../certificate-install-step.js';
import type {
  CommandAnswer,
  InstallCommand,
  InstallFacts,
  InstallRun,
} from '../../certificate-install-step.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Traits {
  protocol: 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1';
  /** The profile it starts on: 3 is a renewal. */
  profile: 2 | 3;
  /** Tries its old way in when the new one fails (A05.FR.08, A02.FR.28, B10.FR.03). */
  fallsBack: boolean;
  /** 1.6: applies a new profile at its next start, not at once. */
  lateProfile: boolean;
  /** Applies a new certificate at its next start, not at once. */
  lateCertificate: boolean;
  /** Something in the charger or its network keeps it from connecting on profile 3. */
  cannotUse3: boolean;
  /** Has another registered client certificate and uses that one on profile 3. */
  otherCertificate: boolean;
  /** Refuses every restart. */
  refusesRestart: boolean;
  /**
   * Something ends its encryption before the OCPP server, with a certificate of another root: it
   * trusts that one by its built-in roots.
   */
  behindGateway: boolean;
}

/** Small and fast (mulberry32): the same seed gives the same walk. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Certificate {
  id: number;
  /** The run it was signed for; 0 before the first one. */
  run: number;
  sentAt: number;
  status: 'active' | 'revoked';
  confirmed: boolean;
  refused: boolean;
  used: boolean;
}

/** Runs one after another on the same charger. */
const MAX_RUNS = 3;
const FINAL = ['done', 'failed', 'cancelled'];
const OLD_LIST = '1';
/** The certificate the charger had before the run, and another registered one. */
const OLD = 1;
const OTHER = 2;

export class Walk {
  now = Date.parse('2026-12-24T00:00:00Z');
  readonly trail: string[] = [];
  /** An operator took the certificate or the authority away. */
  private withdrawn = false;

  run: InstallRun;
  runs = 0;
  /** The priority list before the switch of this run. */
  private previousList = OLD_LIST;

  // What the CSMS stores.
  private profile: number;
  private pending: number | null = null;
  private hasPassword: boolean;
  private readonly certificates: Certificate[] = [];
  private nextId = 10;
  private requested = false;
  private trusted = true;
  private authority = true;
  private online = true;
  private connectedAt: number;
  private connectedProfile: number;
  private connectedCertificate: number | null;
  private charging = false;

  // What the charger holds.
  /** The profile it uses, and the one that waits for its next start (1.6). */
  private chargerProfile: number;
  private waitingProfile: number | null = null;
  private certificate: number | null;
  private oldCertificate: number | null;
  private waitingCertificate: number | null = null;
  /**
   * Roots the CSMS installed. The first one replaces the built-in ones, by which it trusted the
   * server until then.
   */
  private readonly installed = new Set<'server' | 'authority'>();
  /** Slot 1 is the old profile, every other one an entry of a run for profile 3. */
  private list = OLD_LIST;
  private activeSlot = '1';
  /** When a worker first saw it offline. */
  private missingSince: number | null = null;
  /** Unplugged: comes back only when somebody sees to it. */
  private dead = false;

  constructor(
    private readonly traits: Traits,
    private readonly rand: () => number,
  ) {
    this.profile = traits.profile;
    this.chargerProfile = traits.profile;
    this.hasPassword = traits.profile < 3;
    this.certificate = traits.profile === 3 ? OLD : null;
    this.oldCertificate = this.certificate;
    if (traits.profile === 3) this.certificates.push(this.registered(OLD));
    if (traits.otherCertificate) this.certificates.push(this.registered(OTHER));
    this.connectedAt = this.now - DAY;
    this.connectedProfile = traits.profile;
    this.connectedCertificate = this.certificate;
    this.run = this.newRun();
  }

  /** What startCertificateInstall stores. */
  private newRun(): InstallRun {
    this.runs += 1;
    this.requested = false;
    this.missingSince = null;
    const at = new Date(this.now);
    return {
      state: 'queued',
      tries: 0,
      createdAt: at,
      stateSince: at,
      deadlineAt: null,
      requestedAt: null,
      restartSentAt: null,
      progress: { fromProfile: this.profile },
    };
  }

  private registered(id: number): Certificate {
    const sentAt = this.now - DAY;
    return { id, run: 0, sentAt, status: 'active', confirmed: true, refused: false, used: true };
  }

  /**
   * S6: an operator who takes a certificate away shuts out the charger that depends on it: one on
   * profile 3, or a 1.6 charger that was told to use it and does not go back.
   */
  get shutOut(): boolean {
    return this.withdrawn && (this.profile === 3 || (!this.is2x() && !this.traits.fallsBack));
  }

  get final(): boolean {
    return FINAL.includes(this.run.state);
  }

  private note(text: string): void {
    this.trail.push(`${((this.now - this.run.createdAt.getTime()) / MINUTE).toFixed(1)}m ${text}`);
  }

  // --- Signing in ---------------------------------------------------------

  private is2x(): boolean {
    return this.traits.protocol !== 'ocpp1.6';
  }

  /** Whether the CSMS would let these credentials in now. */
  private accepts(way: { profile: number; certificate: number | null }): boolean {
    if (this.installed.size > 0) {
      const onOldAddress = way.profile < 3 && this.traits.behindGateway;
      if (onOldAddress || !this.installed.has('server')) return false;
    }
    if (way.profile < 3) return this.profile < 3 && this.hasPassword;
    if (this.traits.cannotUse3) return false;
    if (this.profile !== 3 && this.pending !== 3) return false;
    return this.certificates.some((c) => c.id === way.certificate && c.status === 'active');
  }

  /** What the charger tries, in order; `start` is a restart, which applies what waited for it. */
  private ways(start: boolean): { profile: number; certificate: number | null }[] {
    const certificate = start ? (this.waitingCertificate ?? this.certificate) : this.certificate;
    const on3 = this.traits.otherCertificate && this.traits.profile < 3 ? OTHER : certificate;
    const ways: { profile: number; certificate: number | null }[] = [];
    const add = (profile: number): void => {
      ways.push({ profile, certificate: profile === 3 ? on3 : null });
      if (profile === 3 && this.traits.fallsBack && this.oldCertificate != null) {
        ways.push({ profile, certificate: this.oldCertificate });
      }
    };
    if (this.is2x() && this.traits.profile < 3 && this.chargerProfile < 3) {
      const slots = start ? this.list.split(',') : [this.activeSlot];
      // Falling back over the list is a SHALL on 2.x (B10.FR.03).
      for (const slot of slots) add(slot === '1' ? 2 : 3);
      return ways;
    }
    const wanted = start ? (this.waitingProfile ?? this.chargerProfile) : this.chargerProfile;
    add(wanted);
    if (wanted === 3 && this.traits.profile < 3 && this.traits.fallsBack) add(2);
    return ways;
  }

  /** Whether the charger gets in with what it holds: now, and after a power loss. */
  canSignIn(start: boolean): boolean {
    return this.ways(start).some((way) => this.accepts(way));
  }

  private connect(start: boolean): void {
    if (this.dead) return;
    const ways = this.ways(start);
    if (start) {
      this.certificate = this.waitingCertificate ?? this.certificate;
      this.waitingCertificate = null;
      if (this.waitingProfile != null) {
        // It uses the new profile from here on, whether it works or not.
        this.chargerProfile = this.waitingProfile;
        this.waitingProfile = null;
      }
    }
    const way = ways.find((w) => this.accepts(w));
    if (way == null) {
      this.note('charger refused');
      this.online = false;
      return;
    }
    if (way.profile === 3) {
      const used = this.certificates.find((c) => c.id === way.certificate);
      if (used != null) used.used = used.confirmed = true;
      if (this.profile < 3) {
        this.profile = 3;
        this.pending = null;
        this.hasPassword = false;
      }
      // A05.FR.06, A02.FR.10: what it does not use is gone.
      this.chargerProfile = 3;
      this.waitingProfile = null;
      this.certificate = way.certificate;
      this.oldCertificate = way.certificate;
    } else {
      // A05.FR.08: back to the old setting.
      this.chargerProfile = way.profile;
      this.activeSlot = '1';
    }
    this.online = true;
    this.connectedAt = this.now;
    this.connectedProfile = way.profile;
    this.connectedCertificate = way.certificate;
    this.note(`charger connected on ${String(way.profile)} (${String(way.certificate)})`);
  }

  private restart(): void {
    this.online = false;
    this.connect(true);
  }

  // --- The commands of the run --------------------------------------------

  /** What the charger does with a command, and what it answers. */
  private handle(command: InstallCommand): Omit<CommandAnswer, 'command'> {
    const accepted = { outcome: 'accepted', detail: null } as const;
    const refused = { outcome: 'refused', detail: 'Rejected' } as const;
    switch (command) {
      case 'check_support':
        return {
          ...accepted,
          support: { oneRootOnly: false, maxChainLength: null, listsRoots: true },
        };
      case 'check_roots': {
        const server = this.installed.has('server');
        const authority = this.installed.has('authority');
        return { ...accepted, roots: { listed: true, server, authority } };
      }
      case 'install_server_root':
        this.installed.add('server');
        return accepted;
      case 'install_authority_root':
        this.installed.add('authority');
        return accepted;
      case 'request_certificate': {
        if (!this.authority || !this.trusted) return accepted;
        const certificate: Certificate = {
          id: this.nextId++,
          run: this.runs,
          sentAt: this.now,
          status: 'active',
          confirmed: false,
          refused: false,
          used: false,
        };
        this.certificates.push(certificate);
        // The OCPP server sends it right away; the network may lose it or its answer.
        const lost = this.rand();
        if (lost > 0.92) {
          certificate.refused = true;
          certificate.status = 'revoked';
        } else if (lost > 0.2) {
          this.install(certificate);
          if (lost > 0.4) certificate.confirmed = true;
        }
        return accepted;
      }
      case 'send_certificate': {
        const certificate = this.newest();
        if (certificate == null || this.holds(certificate.id)) return refused;
        this.install(certificate);
        return accepted;
      }
      case 'switch_profile':
        if (this.is2x()) {
          this.previousList = this.list;
          const slots = this.list.split(',').map(Number);
          this.list = [Math.max(...slots) + 1, ...slots].join(',');
          return accepted;
        }
        // A05.FR.01: a value it has already is refused.
        if (this.waitingProfile === 3 || this.chargerProfile === 3) return refused;
        this.waitingProfile = 3;
        if (!this.traits.lateProfile) this.restartSoon = true;
        return accepted;
      case 'restart':
        if (this.traits.refusesRestart) return refused;
        this.restartSoon = true;
        return accepted;
      case 'restore_profile':
        this.list = this.previousList;
        return accepted;
      case 'close_connection':
        this.reconnectSoon = true;
        return accepted;
      default:
        return accepted;
    }
  }

  private restartSoon = false;
  private reconnectSoon = false;

  private holds(id: number): boolean {
    return this.certificate === id || this.waitingCertificate === id;
  }

  private install(certificate: Certificate): void {
    if (this.traits.lateCertificate) this.waitingCertificate = certificate.id;
    else {
      this.certificate = certificate.id;
      this.reconnectSoon = true;
    }
  }

  private newest(): Certificate | undefined {
    const own = this.certificates.filter((c) => c.run === this.runs);
    return own.find((c) => c.used) ?? own.at(-1);
  }

  // --- The worker ----------------------------------------------------------

  facts(answer: CommandAnswer | null): InstallFacts {
    const certificate = this.requested ? this.newest() : undefined;
    const connected = this.certificates.find((c) => c.id === this.connectedCertificate);
    return {
      station: {
        blocked: false,
        protocol: this.traits.protocol,
        securityProfile: this.profile,
        pendingSecurityProfile: this.pending,
        online: this.online,
        connectedAt: new Date(this.connectedAt),
        connectedSecurityProfile: this.connectedProfile,
        connectedCertificateId: this.connectedCertificate,
        connectedWithOurs:
          connected != null &&
          connected.id !== OTHER &&
          connected.status === 'active' &&
          this.authority,
        connectedTls: this.connectedProfile === 3 || !this.traits.behindGateway,
        gatewayRoot: null,
        startedAt: null,
        charging: this.charging,
        nameProblem: null,
        behindController: false,
        controllerNotReady: false,
        member: false,
        controller: false,
        otherController: false,
        ocppInterface: 'Wired0',
      },
      mayStart: true,
      gate: null,
      authority: this.authority
        ? { id: 'cca_1', trustedEverywhere: this.trusted, signsByHand: false, rsaOnly: false }
        : null,
      rsaAuthority: false,
      server: {
        rootFingerprint: 'SR',
        rootProven: true,
        tlsUrl: 'wss://ocpp.example.com',
        addressProblem: null,
      },
      request: null,
      certificate:
        certificate == null
          ? null
          : {
              id: certificate.id,
              status: certificate.status,
              sent: true,
              forRsaKey: false,
              sentAt: new Date(certificate.sentAt),
              confirmed: certificate.confirmed,
              refused: certificate.refused,
              refusedReason: null,
              used: certificate.used,
              discarded: false,
              trustedEverywhere: this.trusted && this.authority,
            },
      answer,
    };
  }

  /** One look of a worker: decisions and commands until the run waits, or the worker dies. */
  look(): string | null {
    this.missingSince = this.online ? null : (this.missingSince ?? this.now);
    if (this.final) this.completeLate();
    let answer: CommandAnswer | null = null;
    for (let step = 0; step < 30 && !this.final; step++) {
      const decision = advanceInstall(this.run, this.facts(answer), new Date(this.now));
      answer = null;
      const { send } = decision;
      const interrupts =
        send === 'restart' ||
        send === 'close_connection' ||
        (send === 'switch_profile' && !this.is2x());
      if (interrupts && this.charging) return `S7: ${send} while a car charges`;
      if (send === 'switch_profile' || send === 'restart') {
        const own = this.newest();
        if (
          own?.confirmed !== true ||
          own.status !== 'active' ||
          !this.trusted ||
          !this.authority
        ) {
          return `S1: ${send} before the charger can use profile 3`;
        }
        if (send === 'restart' && this.pending !== 3) return 'S1: restart without pending profile';
      }
      const problem = this.store(decision);
      if (problem != null) return problem;
      if (send == null) {
        if (decision.nextActionAt == null || decision.nextActionAt.getTime() > this.now) break;
        continue;
      }
      if (send === 'request_certificate') this.requested = true;
      if (send === 'switch_profile') {
        this.pending = 3;
        this.run = { ...this.run, progress: { ...this.run.progress, prioritySent: true } };
      }
      const fate = this.rand();
      if (fate < 0.05) {
        this.note(`worker dies before ${send}`);
        return null;
      }
      let outcome: Omit<CommandAnswer, 'command'>;
      if (!this.online) outcome = { outcome: 'offline', detail: null };
      else if (fate < 0.12) outcome = { outcome: 'no_answer', detail: null };
      else {
        outcome = this.handle(send);
        if (fate < 0.2) outcome = { outcome: 'no_answer', detail: null };
        // The OCPP server stores what the charger said, whatever becomes of the worker.
        const sent = this.newest();
        if (send === 'send_certificate' && outcome.outcome === 'accepted' && sent != null) {
          sent.confirmed = true;
        }
        if (fate >= 0.2 && fate < 0.25) {
          this.note(`${send}: ${outcome.outcome}, worker dies`);
          return null;
        }
      }
      this.note(`${send}: ${outcome.outcome}`);
      answer = { command: send, ...outcome };
    }
    return null;
  }

  /** completeLateInstalls. */
  private completeLate(): void {
    if (this.run.state === 'done' || signedInWith(this.run.progress, this.facts(null)) == null)
      return;
    this.note(`${this.run.state} -> done, signed in later`);
    this.run = { ...this.run, state: 'done' };
  }

  /** The state of the last run says what is true of the station. */
  truthful(): boolean {
    const { station, certificate } = this.facts(null);
    const on3 = station.securityProfile === 3 && this.online && station.connectedWithOurs;
    const renewal = (this.run.progress.fromProfile ?? 3) === 3;
    const proven = certificate?.used === true || !renewal;
    return !this.final || !on3 || !proven || this.run.state === 'done';
  }

  /** What certificate-install.ts stores: the decision, and what a failed run takes back. */
  private store(decision: ReturnType<typeof advanceInstall>): string | null {
    const { next } = decision;
    if (decision.takeBack && !this.takeBack()) return null;
    if (next !== this.run.state) {
      this.note(`${this.run.state} -> ${next} ${decision.reason ?? ''}`);
    }
    this.run = {
      ...this.run,
      state: next,
      stateSince: next === this.run.state ? this.run.stateSince : new Date(this.now),
      tries: decision.tries,
      deadlineAt: decision.deadlineAt,
      restartSentAt: decision.restartSentAt,
      progress: { ...decision.progress, ...(decision.send == null ? {} : decision.marks) },
    };
    return null;
  }

  private takeBack(): boolean {
    const own = this.certificates.filter((c) => c.run === this.runs);
    if (own.some((c) => c.used) && (this.profile === 3 || this.pending === 3)) return false;
    for (const c of own) if (!c.used) c.status = 'revoked';
    if (this.run.progress.switchSentAt != null && this.profile < 3) this.pending = null;
    this.note('taken back');
    return true;
  }

  // --- What happens around it ----------------------------------------------

  /** One random event. */
  event(allowed: { operator: boolean; servers: boolean }): void {
    if (this.final && this.runs < MAX_RUNS && this.rand() < 0.2) {
      this.run = this.newRun();
      this.note(`run ${String(this.runs)}`);
    }
    const r = this.rand();
    if (this.restartSoon && r < 0.4) {
      this.restartSoon = this.reconnectSoon = false;
      this.note('charger restarts');
      this.restart();
    } else if (this.reconnectSoon && r < 0.6) {
      this.reconnectSoon = false;
      this.connect(false);
    } else if (r < 0.66) {
      const steps = [5 * SECOND, 30 * SECOND, 3 * MINUTE, 6 * MINUTE, 20 * MINUTE, 3 * HOUR];
      this.now += steps[Math.floor(this.rand() * steps.length)] ?? 0;
    } else if (r < 0.74) {
      this.note('connection lost');
      this.online = false;
      this.connect(false);
    } else if (r < 0.79) {
      this.note('power loss');
      this.restartSoon = this.reconnectSoon = false;
      this.restart();
    } else if (r < 0.82) {
      this.note(this.dead ? 'plugged in' : 'unplugged');
      this.dead = !this.dead;
      if (this.dead) this.online = false;
      else this.restart();
    } else if (r < 0.88) {
      this.charging = !this.charging && this.online;
    } else if (r < 0.91) {
      this.now += DAY * this.rand() * 3;
    } else if (r < 0.95 && allowed.servers) {
      this.trusted = !this.trusted;
      this.note(`servers agree: ${String(this.trusted)}`);
    } else if (r < 0.96 && allowed.operator) {
      this.cancel();
    } else if (r < 0.965 && allowed.operator) {
      const own = this.newest();
      if (own != null) {
        this.note('operator revokes the certificate');
        own.status = 'revoked';
        this.withdrawn = true;
      }
    } else if (r < 0.97 && allowed.operator) {
      this.note('authority removed');
      this.authority = false;
      this.withdrawn = true;
    } else if (r < 0.975 && allowed.operator && this.pending != null) {
      // The Security Profile field answers 409 while a run is open; should it happen all the same:
      this.note('pending profile taken back');
      this.pending = null;
      this.withdrawn = true;
    }
    if (!this.online && !this.dead && this.rand() < 0.5) this.connect(false);
  }

  private cancel(): void {
    const early = ['queued', 'preparing', 'requested', 'signed', 'installed', 'switching'];
    const { progress } = this.run;
    if (!early.includes(this.run.state) || progress.prioritySent === true) return;
    this.note('cancelled');
    const told = this.pending === 3 && progress.switchSentAt == null;
    if (this.profile < 3 && progress.mayHoldProfile !== true && !told) this.takeBack();
    this.run = { ...this.run, state: 'cancelled' };
  }

  /** S8: a charger that vanished in the middle of its switch shows as Not Back Online in time. */
  notBackInTime(): boolean {
    if (this.final || this.online || this.missingSince == null) return true;
    if (this.run.progress.prioritySent !== true || this.run.state === 'not_back') return true;
    return this.now - this.missingSince <= NOT_BACK_AFTER_MS + MINUTE;
  }

  /** Nothing happens any more but time: the run must end by itself. */
  runOut(): string | null {
    this.settle();
    const end = this.run.createdAt.getTime() + MAX_RUN_MS + 8 * DAY;
    // A charger that is there and has no car keeps no run waiting.
    const soon = this.now + 3 * DAY;
    while (!this.final) {
      if (this.now > end) return 'the run never ends';
      if (this.now > soon && this.online && !this.charging) return 'the run waits for nothing';
      this.now += this.now - this.run.createdAt.getTime() < DAY ? 10 * MINUTE : 6 * HOUR;
      const problem = this.look();
      if (problem != null) return problem;
      this.settle();
    }
    return null;
  }

  /** The restart or reconnection a command asked for happens now. */
  private settle(): void {
    const { restartSoon, reconnectSoon } = this;
    this.restartSoon = this.reconnectSoon = false;
    if (restartSoon) this.restart();
    else if (reconnectSoon) this.connect(false);
  }
}
