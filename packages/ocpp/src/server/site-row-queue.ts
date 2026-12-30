// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import {
  addLoadManagementRecomputeJobs,
  applyStationLimitEvents,
  isPgLockTimeout,
  markLoadManagementStale,
  storeLoadManagementRecompute,
  withLockTimeout,
} from '@evtivity/database';
import type { StationLimitEvent } from '@evtivity/database';
import type { Logger } from '@evtivity/lib';
import { defaultConnectionAuthConcurrency } from './connection-auth-limiter.js';
import type { ProjectionLookups } from './projection-support/lookups.js';

/**
 * Most station events of one site applied in one transaction. It bounds how
 * long this process holds the site row at a time; the rest takes the next turn.
 */
export const MAX_EVENTS_PER_TRANSACTION = 50;

/**
 * How long one turn waits for a site row held elsewhere. Then its work goes
 * back to the front of its site and the next site gets the connection.
 */
export const SITE_ROW_LOCK_TIMEOUT_MS = 1_000;

/** A site row held elsewhere for this long is worth a warning. */
const HELD_ROW_WARN_MS = 30_000;

/**
 * The sites worked on at once: a quarter of the database pool, and 2 where the
 * pool leaves a connection for messages beside them and the default connection
 * authentications, so one held site never stops the events of the others.
 */
export function siteRowConcurrency(poolMax: number): number {
  const besideAuth = poolMax - defaultConnectionAuthConcurrency(poolMax) - 1;
  return Math.max(1, Math.floor(poolMax / 4), Math.min(2, besideAuth));
}

/**
 * The connections of the pool that messages always have, whatever connection
 * authentications and site rows take. None or less: a held site row and a
 * reconnect wave together can stop every message.
 */
export function messageConnections(poolMax: number, authConcurrency: number): number {
  return poolMax - authConcurrency - siteRowConcurrency(poolMax);
}

/** Warns at startup when the pool leaves the messages no connection of their own. */
export function warnWithoutMessageConnections(
  logger: Pick<Logger, 'warn'>,
  poolMax: number,
  authConcurrency: number = defaultConnectionAuthConcurrency(poolMax),
): void {
  if (messageConnections(poolMax, authConcurrency) >= 1) return;
  logger.warn(
    { poolMax, authConcurrency, siteRowConcurrency: siteRowConcurrency(poolMax) },
    'The database pool leaves no connection for station messages when stations reconnect: raise DB_POOL_MAX or lower OCPP_AUTH_MAX_CONCURRENT',
  );
}

interface LimitEventWork {
  kind: 'event';
  stationUuid: string;
  event: StationLimitEvent;
  queuedAtMs: number;
  resolve: (changed: boolean) => void;
  reject: (err: unknown) => void;
}

interface StatementWork {
  kind: 'statement';
  /** Ends the caller's promise, or throws the lock timeout: nothing was stored then. */
  run: () => Promise<void>;
}

/** The waiting resend marks of one site, as one statement. */
interface ResendMarkWork {
  kind: 'resendMark';
  stationOcppIds: Set<string>;
  waiting: { resolve: () => void; reject: (err: unknown) => void }[];
}

type SiteWrite = LimitEventWork | StatementWork | ResendMarkWork;

/** The waiting recompute requests of one site, as one. */
interface RecomputeHint {
  stationOcppIds: Set<string>;
  /** What the first of them named; it only labels the job. */
  trigger: string;
  done: (() => void)[];
}

interface SiteWork {
  writes: SiteWrite[];
  hint: RecomputeHint | null;
}

export interface SiteRowQueueOptions {
  sql: postgres.Sql;
  lookups: Pick<ProjectionLookups, 'resolveStationUuid' | 'resolveSiteId'>;
  logger: Pick<Logger, 'warn'>;
  /** Keeps work nobody waits for until it ended (`EventBus.track`), for shutdown and tests. */
  track: (work: Promise<unknown>) => unknown;
  /** Sites worked on at once, each on one database connection. */
  maxConcurrent: number;
  /** Milliseconds of a clock that never goes back. */
  now?: () => number;
}

/**
 * The writes of this process on a site's `site_load_management` row, which a
 * load management cycle may hold. Work of one site runs one at a time on one
 * connection; at most `maxConcurrent` sites run at once, in turn. So a held row
 * costs one connection, not one per charging station of the site, and the
 * messages of every other site keep the rest of the pool.
 *
 * Station events and statements keep their arrival order, and events that wait
 * together share one transaction. The waiting resend marks of a site are one
 * statement in the place of the first: a mark only asks for a send. Recompute requests are hints: nobody waits
 * for them, the waiting ones of a site are one, and they go after its events.
 *
 * Nothing is dropped here. A projection lane waits for its own event, so the
 * queue never holds more events than there are lanes, and one hint per site
 * with each station once. The site only chooses the queue; the statements read
 * the station's site themselves, so a station that just moved is still written
 * to the right row.
 */
export class SiteRowQueue {
  private active = 0;
  private readonly waiting = new Map<string, SiteWork>();
  /** Sites with waiting work and none running, longest waiting first. */
  private readonly ready: string[] = [];
  private readonly running = new Set<string>();
  /** Stations whose site is looked up for a hint now. */
  private readonly hintLookups = new Set<string>();
  /** Since when each site's row is held elsewhere, and whether that was logged. */
  private readonly held = new Map<string, { sinceMs: number; warned: boolean }>();
  private readonly now: () => number;

  constructor(private readonly options: SiteRowQueueOptions) {
    this.now = options.now ?? (() => performance.now());
  }

  /** Moves the station's limit record. Resolves true when it changed. */
  async applyLimitEvent(stationUuid: string, event: StationLimitEvent): Promise<boolean> {
    const queuedAtMs = this.now();
    const site = await this.siteKey(stationUuid);
    return new Promise<boolean>((resolve, reject) => {
      this.add(site, { kind: 'event', stationUuid, event, queuedAtMs, resolve, reject });
    });
  }

  /**
   * Runs one statement that writes the row of the station's site, in its own
   * transaction. It may run again when the row was held: nothing was stored then.
   */
  async run<T>(
    stationOcppId: string,
    statement: (sql: postgres.TransactionSql) => Promise<T>,
  ): Promise<T> {
    const site = await this.siteKeyOfOcppId(stationOcppId);
    return new Promise<T>((resolve, reject) => {
      this.add(site, {
        kind: 'statement',
        run: async () => {
          try {
            resolve(await withLockTimeout(this.options.sql, SITE_ROW_LOCK_TIMEOUT_MS, statement));
          } catch (err: unknown) {
            if (isPgLockTimeout(err)) throw err;
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });
    });
  }

  /** The next cycle of the station's site sends its limits again (`markLoadManagementStale`). */
  async markForResend(stationOcppId: string): Promise<void> {
    const site = await this.siteKeyOfOcppId(stationOcppId);
    return new Promise<void>((resolve, reject) => {
      const mark: ResendMarkWork = {
        kind: 'resendMark',
        stationOcppIds: new Set([stationOcppId]),
        waiting: [{ resolve, reject }],
      };
      const waiting = this.waiting.get(site)?.writes.find((w) => w.kind === 'resendMark');
      if (waiting != null) joinMark(waiting, mark);
      else this.add(site, mark);
    });
  }

  /**
   * Asks the worker to compute the station's site again soon. Nobody waits for
   * it; a failure is logged, and the periodic cycle covers it.
   */
  requestRecompute(stationOcppId: string, trigger: string): void {
    // A lookup of this station already runs: its mark comes after this request too.
    if (this.hintLookups.has(stationOcppId)) return;
    this.hintLookups.add(stationOcppId);
    this.options.track(
      this.siteKeyOfOcppId(stationOcppId).then((site) => {
        this.hintLookups.delete(stationOcppId);
        this.addHint(site, stationOcppId, trigger);
      }),
    );
  }

  // A station whose site is unknown (none, or the read failed) gets its own
  // queue: the site chooses only the order and the connections.
  private async siteKey(stationUuid: string): Promise<string> {
    try {
      return (await this.options.lookups.resolveSiteId(stationUuid)) ?? stationUuid;
    } catch {
      // fail-open: the write itself runs next and reports a database failure to its caller.
      return stationUuid;
    }
  }

  private async siteKeyOfOcppId(stationOcppId: string): Promise<string> {
    let stationUuid: string | null;
    try {
      stationUuid = await this.options.lookups.resolveStationUuid(stationOcppId);
    } catch {
      // fail-open: as in siteKey.
      return stationOcppId;
    }
    return stationUuid == null ? stationOcppId : this.siteKey(stationUuid);
  }

  private workOf(site: string): SiteWork {
    let work = this.waiting.get(site);
    if (work == null) {
      work = { writes: [], hint: null };
      this.waiting.set(site, work);
      if (!this.running.has(site)) this.ready.push(site);
    }
    return work;
  }

  private add(site: string, write: SiteWrite): void {
    this.workOf(site).writes.push(write);
    this.startReady();
  }

  private addHint(site: string, stationOcppId: string, trigger: string): void {
    const work = this.workOf(site);
    if (work.hint == null) {
      const hint: RecomputeHint = { stationOcppIds: new Set([stationOcppId]), trigger, done: [] };
      this.options.track(new Promise<void>((resolve) => hint.done.push(resolve)));
      work.hint = hint;
    } else {
      work.hint.stationOcppIds.add(stationOcppId);
    }
    this.startReady();
  }

  private startReady(): void {
    while (this.active < this.options.maxConcurrent && this.ready.length > 0) {
      // A site with events goes before the sites that only have a hint.
      const withWrites = this.ready.findIndex((s) => (this.waiting.get(s)?.writes.length ?? 0) > 0);
      const [site] = this.ready.splice(Math.max(0, withWrites), 1);
      if (site == null) return;
      void this.runTurn(site);
    }
  }

  private async runTurn(site: string): Promise<void> {
    this.active++;
    this.running.add(site);
    const startedAtMs = this.now();
    try {
      const work = this.waiting.get(site);
      this.waiting.delete(site);
      if (work == null) return;
      if (work.writes.length === 0) {
        if (work.hint == null) return;
        if (await this.storeHint(site, work.hint)) this.held.delete(site);
        else this.rowHeld(site, startedAtMs);
        return;
      }
      const taken = takeTurn(work.writes);
      if (work.writes.length > 0 || work.hint != null) this.waiting.set(site, work);
      const again = await this.runWrites(taken);
      if (again.length > 0) {
        this.putBack(site, again);
        this.rowHeld(site, startedAtMs);
      } else {
        this.held.delete(site);
      }
    } finally {
      this.active--;
      this.running.delete(site);
      // Behind the sites that waited meanwhile: one busy site never starves another.
      if (this.waiting.has(site)) this.ready.push(site);
      this.startReady();
    }
  }

  /** Work whose row was held goes back to the front, in order; waiting marks stay one. */
  private putBack(site: string, again: SiteWrite[]): void {
    const { writes } = this.workOf(site);
    const [first] = again;
    const later = writes.findIndex((w) => w.kind === 'resendMark');
    const waiting = writes[later];
    if (first?.kind === 'resendMark' && waiting?.kind === 'resendMark') {
      joinMark(first, waiting);
      writes.splice(later, 1);
    }
    writes.unshift(...again);
  }

  /** Logs a row that stays held once, with what waits for it. */
  private rowHeld(site: string, sinceMs: number): void {
    const held = this.held.get(site) ?? { sinceMs, warned: false };
    this.held.set(site, held);
    const heldMs = this.now() - held.sinceMs;
    if (held.warned || heldMs < HELD_ROW_WARN_MS) return;
    held.warned = true;
    const waitingEvents = (this.waiting.get(site)?.writes ?? []).filter(
      (w) => w.kind === 'event',
    ).length;
    this.options.logger.warn(
      { siteId: site, waitingEvents, heldMs: Math.round(heldMs) },
      'The load management row of a site is held for long, its station events wait',
    );
  }

  /** Never throws. Returns the work to run again, in order: the row was held. */
  private async runWrites(taken: SiteWrite[]): Promise<SiteWrite[]> {
    const [first] = taken;
    if (first?.kind === 'resendMark') return this.storeMark(first);
    if (first?.kind !== 'statement') {
      return this.applyEvents(taken.filter((w) => w.kind === 'event'));
    }
    try {
      await first.run();
      return [];
    } catch {
      // fail-open: only the lock timeout is thrown here, the caller got every other error.
      return [first];
    }
  }

  /** Never throws. Every caller of the mark gets its result, or the mark runs again. */
  private async storeMark(mark: ResendMarkWork): Promise<ResendMarkWork[]> {
    try {
      await withLockTimeout(this.options.sql, SITE_ROW_LOCK_TIMEOUT_MS, (tx) =>
        markLoadManagementStale(tx, [...mark.stationOcppIds]),
      );
    } catch (err: unknown) {
      if (isPgLockTimeout(err)) return [mark];
      for (const w of mark.waiting) w.reject(err);
      return [];
    }
    for (const w of mark.waiting) w.resolve();
    return [];
  }

  /** Every event gets its own result or error, except the ones returned to run again. */
  private async applyEvents(events: LimitEventWork[]): Promise<LimitEventWork[]> {
    const startedAtMs = this.now();
    const again: LimitEventWork[] = [];
    const failed = (work: LimitEventWork, err: unknown): void => {
      if (isPgLockTimeout(err)) again.push(work);
      else work.reject(err);
    };
    try {
      const results = await applyStationLimitEvents(
        this.options.sql,
        events.map((e) => ({
          stationUuid: e.stationUuid,
          event: e.event,
          waitedMs: startedAtMs - e.queuedAtMs,
        })),
        { lockTimeoutMs: SITE_ROW_LOCK_TIMEOUT_MS },
      );
      events.forEach((e, i) => {
        const result = results[i];
        if (result == null) failed(e, new Error('Station limit event without a result'));
        else if ('error' in result) failed(e, result.error);
        else e.resolve(result.changed);
      });
    } catch (err: unknown) {
      for (const e of events) failed(e, err);
    }
    return again;
  }

  /**
   * Never throws. The job is added after the turn, so a slow Redis holds up no
   * site. False when the row was held: the hint waits again.
   */
  private async storeHint(site: string, hint: RecomputeHint): Promise<boolean> {
    const stationOcppIds = [...hint.stationOcppIds];
    const failed = (err: unknown): void => {
      this.options.logger.warn(
        { err, stationIds: stationOcppIds, trigger: hint.trigger },
        'Asking for a load management recompute failed, the periodic cycle covers it',
      );
      endHint(hint);
    };
    let siteIds: string[];
    try {
      siteIds = await withLockTimeout(this.options.sql, SITE_ROW_LOCK_TIMEOUT_MS, (tx) =>
        storeLoadManagementRecompute(tx, { stationOcppIds }),
      );
    } catch (err: unknown) {
      if (!isPgLockTimeout(err)) {
        failed(err);
        return true;
      }
      // The row was held: with what was asked meanwhile, as one.
      const work = this.workOf(site);
      for (const id of work.hint?.stationOcppIds ?? []) hint.stationOcppIds.add(id);
      hint.done.push(...(work.hint?.done ?? []));
      work.hint = hint;
      return false;
    }
    void addLoadManagementRecomputeJobs(siteIds, hint.trigger).then(() => {
      endHint(hint);
    }, failed);
    return true;
  }
}

function endHint(hint: RecomputeHint): void {
  for (const done of hint.done) done();
}

function joinMark(mark: ResendMarkWork, other: ResendMarkWork): void {
  for (const id of other.stationOcppIds) mark.stationOcppIds.add(id);
  mark.waiting.push(...other.waiting);
}

/** Takes the next statement, or the next station events up to the next statement. */
function takeTurn(writes: SiteWrite[]): SiteWrite[] {
  let count = 0;
  while (count < MAX_EVENTS_PER_TRANSACTION && writes[count]?.kind === 'event') count++;
  return writes.splice(0, Math.max(1, count));
}
