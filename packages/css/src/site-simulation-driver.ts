// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Drives the per-site automatic simulation runs
// in every simulator mode. It only reads the database: the runs the API writes,
// the simulator stations and the cards. Every action goes through the
// `css_commands` channel to simulator stations, as chaos mode does.

import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';
import type { PubSubClient } from '@evtivity/lib';
import { logger as log } from './lib/logger.js';
import { paymentsTestOnly } from '@evtivity/lib/payment-test-mode';
import { loadDriverTokens, type PoolToken } from './chaos-tokens.js';
import {
  SITE_SIMULATION_CHARGE_MS,
  SITE_SIMULATION_REFRESH_MS,
  SITE_SIMULATION_TICK_MS,
  carsAfterPublish,
  siteSimulationStep,
  type SimulatedCar,
  type SiteEvse,
  type SiteRun,
} from './site-simulation.js';

/** Runs that ended this long ago still get their sessions stopped after a simulator restart. */
const ENDED_RUN_ADOPT_MS = 24 * 60 * 60_000;

interface RunRow {
  id: string;
  site_id: string;
  cars: number;
  driver_id: string | null;
  remaining_ms: number;
  live: boolean;
}

interface EvseRow {
  site_id: string;
  station_id: string;
  evse_id: number;
  free: boolean;
  charging: boolean;
}

export class SiteSimulationDriver {
  private runs: SiteRun[] = [];
  private evses: SiteEvse[] = [];
  private charging = new Set<string>();
  private tokensByDriver = new Map<string, PoolToken[]>();
  private busyTokens = new Set<string>();
  private cars: SimulatedCar[] = [];
  private allowStarts = false;
  private adopted = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(
    private readonly sql: postgres.Sql,
    private readonly pubsub: PubSubClient,
    private readonly random: () => number = Math.random,
  ) {}

  /** The OCPP ids of the stations a live run drives: chaos mode leaves them alone. */
  drivenStations(): ReadonlySet<string> {
    const sites = new Set(this.runs.map((r) => r.siteId));
    return new Set(this.evses.filter((e) => sites.has(e.siteId)).map((e) => e.stationId));
  }

  async start(): Promise<void> {
    await this.refresh();
    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, SITE_SIMULATION_REFRESH_MS);
    this.tickTimer = setInterval(() => {
      void this.tick();
    }, SITE_SIMULATION_TICK_MS);
  }

  stop(): void {
    if (this.tickTimer != null) clearInterval(this.tickTimer);
    if (this.refreshTimer != null) clearInterval(this.refreshTimer);
    this.tickTimer = null;
    this.refreshTimer = null;
  }

  /**
   * Reads the live runs, the simulator EVSEs of their sites and of the cars it
   * drives, and the cards of each run's driver.
   */
  async refresh(): Promise<void> {
    try {
      // Runs that ended within a day are read too, so a restart still stops their cars.
      const runRows = await this.sql<RunRow[]>`
        SELECT id, site_id, cars, driver_id,
          (extract(epoch FROM ends_at - now()) * 1000)::float8 AS remaining_ms,
          (status = 'running' AND ends_at > now()
            -- A site that gained a real station or was published to roaming stops its run's cars.
            -- Operator stations only, as the start route counts them: a Local Controller is none.
            AND NOT EXISTS (
              SELECT 1 FROM charging_stations cs
              WHERE cs.site_id = site_simulation_runs.site_id AND cs.is_simulator = false
                AND cs.is_conformance = false AND cs.kind = 'station'
                -- The CSMS refuses a blocked station: no driver charges there.
                AND cs.onboarding_status <> 'blocked')
            AND NOT EXISTS (
              SELECT 1 FROM ocpi_location_publish p
              WHERE p.site_id = site_simulation_runs.site_id AND p.is_published = true)
          ) AS live
        FROM site_simulation_runs
        WHERE (status = 'running' AND ends_at > now())
          OR coalesce(stopped_at, ends_at) > now() - make_interval(secs => ${ENDED_RUN_ADOPT_MS / 1000})`;
      const settingRows = await this.sql<Array<{ key: string; value: unknown }>>`
        SELECT key, value FROM settings
        WHERE key IN ('payments.provider', 'stripe.publishableKey', 'adyen.environment')`;
      const setting = new Map(settingRows.map((r) => [r.key, r.value]));
      const testOnly = paymentsTestOnly({
        provider: setting.get('payments.provider'),
        stripePublishableKey: setting.get('stripe.publishableKey'),
        adyenEnvironment: setting.get('adyen.environment'),
      });
      const liveRows = runRows.filter((r) => r.live);
      if (!testOnly && liveRows.length > 0) {
        log.warn('Payments may move real money: site simulation runs stop their cars');
      }
      const now = Date.now();
      const runs = (testOnly ? liveRows : []).map((r) => ({
        id: r.id,
        siteId: r.site_id,
        cars: r.cars,
        driverId: r.driver_id,
        endsAtMs: now + r.remaining_ms,
      }));
      const endedRuns = runRows
        .filter((r) => !r.live)
        .map((r) => ({ id: r.id, siteId: r.site_id }));
      const siteIds = [
        ...new Set([
          ...runs.map((r) => r.siteId),
          ...(this.adopted ? [] : endedRuns.map((r) => r.siteId)),
        ]),
      ];
      // A car's station is read by its id, so a station moved to another site still gets its stop.
      const carStations = [...new Set(this.cars.map((c) => c.stationId))];
      const evseRows =
        siteIds.length === 0 && carStations.length === 0
          ? []
          : await this.sql<EvseRow[]>`
              SELECT cs.site_id, cs.station_id, ce.evse_id,
                bool_and(cs.is_online AND ce.status = 'Available') AS free,
                bool_or(ce.status IN ('Charging', 'SuspendedEV', 'SuspendedEVSE', 'Occupied')) AS charging
              FROM charging_stations cs
              JOIN css_stations c ON c.station_id = cs.station_id AND c.enabled = true
              JOIN css_evses ce ON ce.css_station_id = c.id
              WHERE (cs.site_id = ANY(${siteIds}) OR cs.station_id = ANY(${carStations}))
                AND cs.is_simulator = true
                AND cs.is_conformance = false
              GROUP BY cs.site_id, cs.station_id, ce.evse_id`;
      const runSites = runs.map((r) => r.siteId);
      const driverIds = [...new Set(runs.flatMap((r) => (r.driverId != null ? [r.driverId] : [])))];
      const tokensByDriver = await loadDriverTokens(this.sql, driverIds);
      const busy =
        runSites.length === 0
          ? []
          : await this.sql<Array<{ id_token: string }>>`
              SELECT DISTINCT dt.id_token FROM charging_sessions s
              JOIN driver_tokens dt ON dt.id = s.token_id
              WHERE s.status = 'active'`;
      this.runs = runs;
      this.evses = evseRows.map((e) => ({
        siteId: e.site_id,
        stationId: e.station_id,
        evseId: e.evse_id,
        free: e.free,
      }));
      this.charging = new Set(
        evseRows.filter((e) => e.charging).map((e) => `${e.station_id}:${String(e.evse_id)}`),
      );
      this.tokensByDriver = tokensByDriver;
      this.busyTokens = new Set(busy.map((b) => b.id_token));
      this.allowStarts = true;
      if (!this.adopted) this.adoptRunningCars(now, [...this.runs, ...endedRuns]);
    } catch (err: unknown) {
      // Fail closed: no new car starts until a read succeeds; running cars go on.
      this.allowStarts = false;
      log.warn({ err }, 'Site simulation runs not read, no new simulated car starts');
    }
  }

  /**
   * After a simulator restart, the sessions on a run's EVSEs are taken as its
   * cars: a live run stops them at a charge end or at its own end, a run that
   * ended while the simulator was down stops them at once.
   */
  private adoptRunningCars(
    nowMs: number,
    runs: ReadonlyArray<{ id: string; siteId: string }>,
  ): void {
    this.adopted = true;
    const runBySite = new Map<string, { id: string; siteId: string }>();
    // The live run of a site wins over the ones that ended before it.
    for (const run of [...runs].reverse()) runBySite.set(run.siteId, run);
    for (const run of this.runs) runBySite.set(run.siteId, run);
    for (const evse of this.evses) {
      const run = runBySite.get(evse.siteId);
      if (run == null || !this.charging.has(`${evse.stationId}:${String(evse.evseId)}`)) continue;
      if (this.cars.some((c) => c.stationId === evse.stationId && c.evseId === evse.evseId)) {
        continue;
      }
      this.cars.push({
        runId: run.id,
        stationId: evse.stationId,
        evseId: evse.evseId,
        idToken: '',
        tokenType: 'ISO14443',
        step: 'charging',
        dueAtMs: nowMs + Math.floor(this.random() * SITE_SIMULATION_CHARGE_MS[1]),
      });
    }
  }

  /** One decision step and its commands. */
  async tick(nowMs: number = Date.now()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const step = siteSimulationStep({
        runs: this.runs,
        evses: this.evses,
        cars: this.cars,
        tokensByDriver: this.tokensByDriver,
        busyTokens: this.busyTokens,
        nowMs,
        random: this.random,
        allowStarts: this.allowStarts,
      });
      const published: boolean[] = [];
      for (const a of step.actions) {
        const { action, stationId, ...params } = a;
        try {
          await this.pubsub.publish(
            'css_commands',
            JSON.stringify({ commandId: randomUUID(), stationId, action, params }),
          );
          if (action === 'startCharging') this.busyTokens.add(a.idToken);
          published.push(true);
        } catch (err: unknown) {
          // The car stays at its step, so the next tick sends the command again.
          log.warn({ err, stationId, action }, 'Site simulation command not published');
          published.push(false);
        }
      }
      this.cars = carsAfterPublish(step, published);
    } finally {
      this.ticking = false;
    }
  }
}
