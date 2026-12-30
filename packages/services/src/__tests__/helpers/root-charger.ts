// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A charger with its root certificates, the CSMS rows about them and one run at work on it, for the
// table of certificate-roots-table.test.ts. The charger is as harsh as one may be: the first root it
// is given replaces the ones it came with, by which it trusted its connection until then.

import { advanceInstall, cancellable, onRevocation } from '../../certificate-install-step.js';
import type {
  CommandAnswer,
  InstallCommand,
  InstallDecision,
  InstallFacts,
  InstallRun,
} from '../../certificate-install-step.js';
import { advanceRootInstall } from '../../root-install-step.js';
import type { RootInstallFacts } from '../../root-install-step.js';
import { rootState } from '../../root-state.js';
import type { RootState } from '../../root-state.js';

const MINUTE = 60_000;

/** S and N: of the server certificate now and next. G: of the gateway. A: of the authority. */
export type Root = 'S' | 'N' | 'G' | 'A';

export interface Kind {
  protocol: 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1';
  keeps: 'all' | 'newest';
  lists: boolean;
  /** When a new root counts. */
  reads: 'at once' | 'at its start';
  connects: 'directly' | 'through a gateway';
  /**
   * An EVtivity Local Controller: the root of its setup stays and is on its list, and a restart would
   * drop its chargers (S16).
   */
  controller?: true;
}

/** A root batch, a certificate installation or a renewal. */
export type Work = 'root batch' | 'install' | 'renewal';

/** What an operator does meanwhile. */
export type Act = 'revoke' | 'cancel' | 'remove';

/** What becomes of one command: the charger did it and its answer is lost, it never got it, or the
 *  worker died after it. From then on it may also leave every question for its roots unanswered. */
export type Fault = 'answer lost' | 'command lost' | 'worker died' | 'never lists again';

const FINAL = ['done', 'failed', 'cancelled'];

export class RootCharger {
  private now = Date.parse('2026-12-25T00:00:00Z');
  /** The certificate the server shows leads to this root. */
  private server: Root = 'S';

  // The charger.
  private readonly factory: Root;
  private given: Root[] = [];
  /** What its TLS connections go by now. */
  private trusts: Root[];

  // What the CSMS noted about it.
  private changedAt: number | null = null;
  private startedAt = this.now;
  private rootsListedAt: number | null = null;
  private readonly listedAt = new Map<Root, number>();
  private connection: { at: number; root: Root };

  private run: InstallRun;
  private answer: CommandAnswer | null = null;
  private seen = 0;
  /** The next root is on the list, and its batch goes on. */
  private wanted = true;
  readonly trail: string[] = [];

  constructor(
    private readonly kind: Kind,
    private readonly work: Work,
    private readonly fault: { at: number; what: Fault } | null,
  ) {
    this.factory = kind.connects === 'directly' ? 'S' : 'G';
    this.trusts = [this.factory];
    this.connection = { at: this.now, root: this.factory };
    // A gateway root is Proven on it, or no run starts.
    if (kind.connects !== 'directly' && kind.lists) {
      this.given = ['G'];
      this.rootsListedAt = this.now + 1;
      this.listedAt.set('G', this.now + 1);
    }
    this.now += 10 * MINUTE;
    const at = new Date(this.now);
    this.run = {
      state: 'queued',
      tries: 0,
      createdAt: at,
      stateSince: at,
      deadlineAt: null,
      requestedAt: null,
      restartSentAt: null,
      progress: {},
    };
  }

  private holds(): Root[] {
    const { controller } = this.kind;
    if (controller === true) return [...new Set([this.factory, ...this.given])];
    return this.given.length === 0 ? [this.factory] : this.given;
  }

  /** The root its next connection needs. */
  private needs(): Root {
    return this.kind.connects === 'directly' ? this.server : 'G';
  }

  /** Whether it comes back from a lost connection, or from a power loss. */
  comesBack(from: 'connection' | 'power'): boolean {
    return (from === 'power' ? this.holds() : this.trusts).includes(this.needs());
  }

  /** What the page says about a root on it. */
  page(root: Root): RootState {
    const date = (time: number | null | undefined): Date | null =>
      time == null ? null : new Date(time);
    return rootState({
      changedAt: date(this.changedAt),
      startedAt: date(this.startedAt),
      rootsListedAt: date(this.rootsListedAt),
      listedAt: date(this.listedAt.get(root)),
      knownSince: null,
      readsAtOnce: this.kind.controller === true,
      connection:
        this.kind.connects === 'directly'
          ? { at: new Date(this.connection.at), thisRoot: this.connection.root === root }
          : null,
    });
  }

  get final(): boolean {
    return FINAL.includes(this.run.state) || this.run.state === 'requested';
  }
  get outcome(): string {
    return this.trail.filter((entry) => entry.startsWith('->')).at(-1) ?? '';
  }

  /** The operator changes the certificate of the server: every connection to it ends. */
  changeServer(): void {
    this.trail.push('server certificate changed');
    this.server = 'N';
    if (this.kind.connects === 'directly') this.connect();
  }

  /**
   * What certificate-install.ts, certificate-batch.ts and charger-server-roots.ts make of an act of
   * an operator. The answer on its way is lost with it: the run has another version then.
   */
  act(act: Act): void {
    if (this.final) return;
    this.trail.push(act);
    if (act === 'revoke') {
      const after = onRevocation(this.run);
      if (after === 'ends') this.run = { ...this.run, state: 'failed' };
      if (after === 'ends_after_root') {
        const progress = { ...this.run.progress, endsWith: 'certificate_revoked' } as const;
        this.run = { ...this.run, progress };
        this.answer = null;
      }
    } else {
      this.wanted = false;
      if (act === 'cancel' && cancellable(this.run)) this.run = { ...this.run, state: 'cancelled' };
    }
  }

  /** A power loss, or the end of the connection without one. */
  private connect(start = false): void {
    this.now += MINUTE;
    if (start) this.trusts = [...this.holds()];
    if (!this.trusts.includes(this.needs())) throw new Error('out of service');
    this.connection = { at: this.now, root: this.needs() };
    if (start) this.startedAt = this.now + 1;
  }

  /** One decision of the run and the command it sends. */
  look(): void {
    this.now += MINUTE;
    const decision = this.decide();
    this.answer = null;
    this.store(decision);
    const { send } = decision;
    if (send == null) {
      // Nothing more to do now: the timeouts pass.
      if (decision.nextActionAt != null) {
        this.now = Math.max(this.now, decision.nextActionAt.getTime());
      }
      return;
    }
    const silent = this.fault?.what === 'never lists again' && send === 'check_roots';
    const at = this.fault?.at ?? -1;
    const fault =
      at === this.seen || (silent && at < this.seen) ? (this.fault?.what ?? null) : null;
    this.seen += 1;
    this.trail.push(`${send}${fault == null ? '' : ` (${fault})`}`);
    const outcome =
      fault === 'command lost' ? null : this.handle(send, this.now, (this.now += 1000));
    if (fault === 'worker died') {
      this.run = { ...this.run, deadlineAt: null };
      return;
    }
    this.answer =
      fault == null && outcome != null
        ? { command: send, detail: null, ...outcome }
        : { command: send, outcome: 'no_answer', detail: null };
  }

  private handle(
    command: InstallCommand,
    before: number,
    after: number,
  ): Omit<CommandAnswer, 'command' | 'detail'> {
    const { lists, controller } = this.kind;
    const listed = controller === true ? this.holds() : this.given;
    const has = (root: Root): boolean => listed.includes(root);
    const install = (root: Root): Omit<CommandAnswer, 'command' | 'detail'> => {
      this.given =
        this.kind.keeps === 'newest' ? [root] : [...this.given.filter((r) => r !== root), root];
      if (this.kind.reads === 'at once') this.trusts = [...this.holds()];
      this.changedAt = after;
      return { outcome: 'accepted' };
    };
    switch (command) {
      case 'check_support':
        return {
          outcome: 'accepted',
          support: { oneRootOnly: false, maxChainLength: null, listsRoots: lists },
        };
      case 'check_roots':
        if (!lists) {
          const none = { listed: false, server: false, authority: false };
          return { outcome: 'accepted', roots: none };
        }
        this.rootsListedAt = before;
        for (const root of listed) this.listedAt.set(root, before);
        return {
          outcome: 'accepted',
          roots: {
            listed: true,
            server: has(this.server),
            authority: has('A'),
            next: has('N'),
            gateway: has('G'),
          },
        };
      case 'install_server_root':
        return install(this.server);
      case 'install_authority_root':
        return install('A');
      case 'install_next_root':
        return install('N');
      case 'install_gateway_root':
        return install('G');
      case 'restart_for_root':
        if (controller === true) throw new Error('S16: a restart of a controller');
        this.connect(true);
        return { outcome: 'accepted' };
      default:
        return { outcome: 'accepted' };
    }
  }

  private decide(): InstallDecision {
    const facts = this.facts();
    const now = new Date(this.now);
    if (this.work !== 'root batch') return advanceInstall(this.run, facts, now);
    const root: RootInstallFacts['root'] = {
      fingerprint: 'N',
      rootFor: 'server',
      wanted: this.wanted,
      state: this.page('N'),
    };
    return advanceRootInstall(this.run, { ...facts, root }, now);
  }

  private facts(): InstallFacts {
    const direct = this.kind.connects === 'directly';
    const profile = this.work === 'renewal' ? 3 : 2;
    return {
      station: {
        blocked: false,
        protocol: this.kind.protocol,
        securityProfile: profile,
        pendingSecurityProfile: null,
        online: true,
        connectedAt: new Date(this.connection.at),
        connectedSecurityProfile: profile,
        connectedCertificateId: profile === 3 ? 1 : null,
        connectedWithOurs: profile === 3,
        connectedTls: direct,
        gatewayRoot: !direct && this.page('G') === 'proven' ? 'G' : null,
        startedAt: new Date(this.startedAt),
        charging: false,
        nameProblem: null,
        behindController: false,
        controllerNotReady: false,
        member: false,
        controller: this.kind.controller === true,
        otherController: false,
        ocppInterface: 'Wired0',
      },
      mayStart: true,
      gate: null,
      authority: { id: 'cca_1', trustedEverywhere: true, signsByHand: false, rsaOnly: false },
      rsaAuthority: false,
      server: {
        rootFingerprint: this.server,
        rootProven: this.page(this.server) === 'proven',
        tlsUrl: 'wss://ocpp.example.com',
        addressProblem: null,
      },
      request: null,
      certificate: null,
      answer: this.answer,
    };
  }

  /** What certificate-install.ts stores. */
  private store(decision: InstallDecision): void {
    const { next } = decision;
    if (next !== this.run.state) {
      this.trail.push(`-> ${next}${decision.reason == null ? '' : ` ${decision.reason}`}`);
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
  }
}
