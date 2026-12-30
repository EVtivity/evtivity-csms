// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import type postgres from 'postgres';
import {
  CSS_RECONNECT_SPREAD_S,
  isAllowedSimulatorTarget,
  SIMULATOR_CLIENT_CERTIFICATE_PROBE,
  tryParseJson,
  type PubSubClient,
} from '@evtivity/lib';
import { isOcpp2x, type OcppProtocol } from '@evtivity/lib/ocpp-version';
import { bootSerialNumber, defaultSerialNumber } from '@evtivity/lib/station-serial-number';
import {
  StationSimulator,
  type PluggedInEv,
  type ReservationReply,
  type StationConfig,
} from './station-simulator.js';
import { ClockAlignedScheduler } from './clock-aligned-scheduler.js';
import { isTlsReachable } from './tls-probe.js';
import { config as cssConfig, simulatorServerUrls } from './lib/config.js';
import {
  isCertificateBehavior,
  isRootBehavior,
} from '@evtivity/lib/simulator-certificate-behavior';
import { readMemberControllerUrl } from './member-controller-url.js';
import { readStationSim } from './station-sim-read.js';
import { logger } from './lib/logger.js';
import { isStationStuck, MAX_HEAL_ATTEMPTS, MAX_HEAL_PER_TICK } from './simulator-heal.js';
import type { CssCommandResult } from './chaos-fleet.js';

// Resolve the SP3 PEM bundle from env: prefer the inlined *_PEM variants
// (CDK/ECS path) over the file-path variants (Helm path). Memoized so each
// boot doesn't re-read disk. Returns null when no env-supplied bundle is
// configured; callers fall back to the per-row PEMs on css_stations.
let envCertBundle: { clientCert?: string; clientKey?: string; caCert?: string } | null | undefined;
function getEnvCertBundle(): { clientCert?: string; clientKey?: string; caCert?: string } | null {
  if (envCertBundle !== undefined) return envCertBundle;
  const readFile = (path: string | undefined): string | undefined => {
    if (path == null || path === '') return undefined;
    try {
      return readFileSync(path, 'utf8');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[simulator-manager] Failed to read PEM file ${path}: ${msg}`);
      return undefined;
    }
  };
  const clientCert = cssConfig.CSS_CLIENT_CERT_PEM ?? readFile(cssConfig.CSS_CLIENT_CERT);
  const clientKey = cssConfig.CSS_CLIENT_KEY_PEM ?? readFile(cssConfig.CSS_CLIENT_KEY);
  const caCert = cssConfig.CSS_CA_PEM ?? readFile(cssConfig.CSS_CA_CERT);
  if (clientCert == null && clientKey == null && caCert == null) {
    envCertBundle = null;
    return null;
  }
  envCertBundle = {
    ...(clientCert != null ? { clientCert } : {}),
    ...(clientKey != null ? { clientKey } : {}),
    ...(caCert != null ? { caCert } : {}),
  };
  return envCertBundle;
}

const RESULTS_CHANNEL = 'css_command_results';

const SIMULATOR_NOT_RUNNING = 'The simulator of this station is not running yet';

// The result of one station start: started, or why it did not start.
type StartOutcome = 'started' | 'target_refused' | 'tls_unreachable' | 'start_failed';

const START_OUTCOME_ERRORS: Record<Exclude<StartOutcome, 'started'>, string> = {
  target_refused: 'The simulator target is not the OCPP server, so the station is not started',
  tls_unreachable: 'The TLS server of the OCPP server is not reachable, the simulator retries',
  start_failed: 'The simulator could not connect to the OCPP server, it retries',
};

interface StationRows {
  rows: postgres.Row[];
  evsesByStation: Map<string, StationConfig['evses']>;
}

interface CssCommand {
  commandId?: string;
  stationId: string;
  action: string;
  params: Record<string, unknown>;
}

// Negative-result cache for the TLS reachability probe. Successful probes
// don't need caching -- the simulator boots and the next poll skips it via
// the `simulators.has(stationId)` continue at the top of the loop. Failed
// probes, on the other hand, fire every 5s for every unreachable SP3/SP2
// station while the TLS server is down (initial bring-up, server restart),
// each opening a 3-second TCP+TLS handshake attempt. A short TTL on the
// failure result throttles that without slowing recovery much: a station
// whose TLS server came up still boots within TTL of the next poll.
const TLS_PROBE_FAILURE_TTL_MS = 15_000;

// When the OCPP server restarts, every simulator in a 2000-station fleet sees
// the close at the same instant; with only the 20% backoff jitter they all
// reconnect within ~2 seconds, which saturates postgres on the server side.
// A 1.6 station's first reconnect attempt spreads uniformly over this window
// instead. A 2.1 station spreads through its own RetryBackOffRandomRange (factory
// default the same window, CSS_RETRY_BACK_OFF_DEFAULTS), not through this.
const FLEET_RECONNECT_SPREAD_MS = CSS_RECONNECT_SPREAD_S * 1000;

export class SimulatorManager {
  readonly simulators = new Map<string, StationSimulator>();
  private readonly clockAlignedScheduler: ClockAlignedScheduler;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private syncing = false;
  private readonly sql: postgres.Sql;
  private readonly tlsProbeFailureCache = new Map<string, number>();
  /** Stations whose stored target is not the OCPP server (logged once). */
  private readonly refusedTargets = new Set<string>();
  // Station starts in flight, so the sync and a Come Online never start one twice.
  private readonly starting = new Map<string, Promise<StartOutcome>>();
  // Stations a Come Online started since the current sync cycle read its rows.
  private readonly startedOnCommand = new Set<string>();
  // Per-station self-heal restart counter, reset when a station becomes ready.
  private readonly healAttempts = new Map<string, number>();
  // The model and serial number each running simulator reports in its
  // BootNotification, read when it started.
  private readonly startedIdentity = new Map<string, string>();
  // The device profile each running simulator was built with (null: the OCPP specification).
  private readonly startedDeviceProfile = new Map<string, string>();
  // Optional: when set, dispatchAction publishes a {commandId, success,
  // error?} message to css_command_results so the API can surface
  // simulator-side rejects (e.g. "Cable not plugged in") to the operator.
  private readonly pubsub: PubSubClient | null;
  // In-process listeners of command results (the chaos orchestrator).
  private readonly resultListeners = new Set<(result: CssCommandResult) => void>();
  // Injectable for tests; defaults to constructing a real StationSimulator.
  private readonly makeSimulator: (config: StationConfig, sql: postgres.Sql) => StationSimulator;

  constructor(
    sql: postgres.Sql,
    pubsub?: PubSubClient,
    simulatorFactory?: (config: StationConfig, sql: postgres.Sql) => StationSimulator,
  ) {
    this.sql = sql;
    this.pubsub = pubsub ?? null;
    this.clockAlignedScheduler = new ClockAlignedScheduler();
    this.makeSimulator = simulatorFactory ?? ((config, s) => new StationSimulator(config, s));
  }

  async start(): Promise<void> {
    await this.syncStations();
    this.pollTimer = setInterval(() => {
      this.syncStations().catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`[simulator-manager] syncStations error: ${msg}`);
      });
    }, 5000);
    this.clockAlignedScheduler.start();
  }

  async stop(): Promise<void> {
    if (this.pollTimer != null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.clockAlignedScheduler.stop();
    for (const sim of this.simulators.values()) {
      await sim.stop();
    }
    this.simulators.clear();
  }

  get simulatorCount(): number {
    return this.simulators.size;
  }

  /** The dynamic QR code a simulated station's display shows at that time (`webPaymentQrUrl`). */
  displayQrUrl(stationId: string, evseId: number, atMs: number): string | null {
    return this.simulators.get(stationId)?.webPaymentQrUrl(evseId, atMs) ?? null;
  }

  async handleCommand(raw: string): Promise<void> {
    const parsed = tryParseJson(raw);
    if (parsed === undefined) {
      console.log('[simulator-manager] Failed to parse command JSON');
      return;
    }
    const cmd = parsed as CssCommand;

    if (cmd.action === SIMULATOR_CLIENT_CERTIFICATE_PROBE) {
      const bundle = getEnvCertBundle();
      const available = bundle?.clientCert != null && bundle.clientKey != null;
      await this.publishResult(cmd.commandId, true, undefined, { available });
      return;
    }

    // Come Online brings up a simulator that is not running yet (the sync starts
    // a fleet one station at a time), and never starts a station twice.
    if (cmd.action === 'comeOnline') {
      const pending = this.starting.get(cmd.stationId);
      if (pending != null) {
        await this.publishStartOutcome(cmd.commandId, await pending);
        return;
      }
      if (!this.simulators.has(cmd.stationId)) {
        await this.startOnCommand(cmd);
        return;
      }
    }

    const sim = this.simulators.get(cmd.stationId);
    if (!sim) {
      console.log(`[simulator-manager] No simulator found for station: ${cmd.stationId}`);
      await this.publishResult(cmd.commandId, false, SIMULATOR_NOT_RUNNING);
      return;
    }

    await this.dispatchAction(sim, cmd.action, cmd.params, cmd.commandId);
  }

  // Starts the station of a Come Online command from its enabled css_stations row.
  private async startOnCommand(cmd: CssCommand): Promise<void> {
    // Kept from the reap of a sync cycle that read its rows before the row was enabled.
    this.startedOnCommand.add(cmd.stationId);
    let read: StationRows;
    try {
      read = await this.readStationRows(cmd.stationId);
    } catch (err: unknown) {
      logger.warn(
        { err, stationId: cmd.stationId },
        'Simulator station read failed, Come Online is refused',
      );
      await this.publishResult(cmd.commandId, false, SIMULATOR_NOT_RUNNING);
      return;
    }
    const row = read.rows.find((r) => r.station_id === cmd.stationId);
    if (row == null) {
      await this.publishResult(cmd.commandId, false, SIMULATOR_NOT_RUNNING);
      return;
    }
    const outcome = await this.startStation(row, read.evsesByStation);
    await this.publishStartOutcome(cmd.commandId, outcome);
  }

  private async publishStartOutcome(
    commandId: string | undefined,
    outcome: StartOutcome,
  ): Promise<void> {
    if (outcome === 'started') {
      await this.publishResult(commandId, true);
      return;
    }
    await this.publishResult(commandId, false, START_OUTCOME_ERRORS[outcome]);
  }

  /** Calls the listener with every command result; returns the unsubscribe. */
  onCommandResult(listener: (result: CssCommandResult) => void): () => void {
    this.resultListeners.add(listener);
    return () => {
      this.resultListeners.delete(listener);
    };
  }

  private async publishResult(
    commandId: string | undefined,
    success: boolean,
    error?: string,
    data?: Record<string, unknown>,
  ): Promise<void> {
    if (commandId == null) return;
    for (const listener of this.resultListeners) {
      try {
        listener({ commandId, success, ...(error != null ? { error } : {}) });
      } catch (err) {
        logger.warn({ err, commandId }, 'Command result listener failed');
      }
    }
    if (this.pubsub == null) return;
    try {
      await this.pubsub.publish(
        RESULTS_CHANNEL,
        JSON.stringify({
          commandId,
          success,
          ...(error != null ? { error } : {}),
          ...(data != null ? { data } : {}),
        }),
      );
    } catch (err) {
      logger.warn({ err, commandId }, 'Publish of the command result failed, the API times out');
    }
  }

  private async syncStations(): Promise<void> {
    if (this.syncing) {
      // Surface back-pressure so ops can see when a sync cycle is taking
      // longer than the 5s poll. Silent skips mask the case where every
      // cycle drags and new simulators never get picked up.
      console.log('[simulator-manager] previous syncStations still running, skipping this tick');
      return;
    }
    this.syncing = true;
    try {
      await this.syncStationsInner();
    } finally {
      this.syncing = false;
    }
  }

  // The identity columns of the station as stored now. Falls back to the
  // cycle's row when the read fails or finds nothing (a deleted station is
  // reaped by the next poll).
  private async readStationIdentityRow(
    stationId: string,
    cycleRow: IdentityRow,
  ): Promise<IdentityRow> {
    try {
      const [current] = await this.sql`
        SELECT cs.model, cs.serial_number, cs.firmware_version, v.name AS vendor_name
        FROM charging_stations cs
        LEFT JOIN vendors v ON v.id = cs.vendor_id
        WHERE cs.station_id = ${stationId}
      `;
      return current ?? cycleRow;
    } catch (err: unknown) {
      logger.warn(
        { err, stationId },
        'Station identity read failed, starting with the identity read at the start of the sync',
      );
      return cycleRow;
    }
  }

  // The enabled css_stations rows (one station's when stationId is set) and their EVSEs.
  private async readStationRows(stationId?: string): Promise<StationRows> {
    // The two queries are independent -- one reads css_stations, the other
    // reads css_evses. Running them sequentially adds one DB round-trip
    // per poll cycle for no reason.
    const stationFilter =
      stationId != null ? this.sql`AND s.station_id = ${stationId}` : this.sql``;
    const [rows, evseRows] = await Promise.all([
      this.sql`
        SELECT
          s.id,
          s.station_id,
          cs.ocpp_protocol,
          cs.security_profile,
          s.target_url,
          s.password,
          s.device_profile,
          s.certificate_behavior,
          s.root_behaviors,
          cs.model,
          cs.serial_number,
          cs.firmware_version,
          cs.iccid,
          cs.imsi,
          s.client_cert,
          s.client_key,
          s.ca_cert,
          v.name AS vendor_name
        FROM css_stations s
        INNER JOIN charging_stations cs ON cs.station_id = s.station_id
        LEFT JOIN vendors v ON v.id = cs.vendor_id
        WHERE s.enabled = true ${stationFilter}
      `,
      this.sql`
        SELECT
          e.css_station_id,
          e.evse_id,
          e.connector_id,
          e.connector_type,
          e.max_power_w,
          e.phases,
          e.voltage
        FROM css_evses e
        INNER JOIN css_stations s ON s.id = e.css_station_id
        WHERE s.enabled = true ${stationFilter}
        ORDER BY e.evse_id, e.connector_id
      `,
    ]);

    // Evses grouped by station PK
    const evsesByStation: StationRows['evsesByStation'] = new Map();

    for (const e of evseRows) {
      const stationPk = e.css_station_id as string;
      let list = evsesByStation.get(stationPk);
      if (!list) {
        list = [];
        evsesByStation.set(stationPk, list);
      }
      list.push({
        evseId: e.evse_id as number,
        connectorId: e.connector_id as number,
        connectorType: e.connector_type as
          | 'ac_type2'
          | 'ac_type1'
          | 'dc_ccs2'
          | 'dc_ccs1'
          | 'dc_chademo',
        maxPowerW: e.max_power_w as number,
        phases: e.phases as number,
        voltage: e.voltage as number,
      });
    }

    return { rows, evsesByStation };
  }

  private async syncStationsInner(): Promise<void> {
    this.startedOnCommand.clear();
    const { rows, evsesByStation } = await this.readStationRows();

    // Track which station IDs are currently in the DB
    const currentStationIds = new Set<string>();
    // Bound self-heal restarts this poll so recovering a large jammed fleet does
    // not recreate the simultaneous-reconnect herd that jammed it.
    let healedThisTick = 0;

    for (const row of rows) {
      const stationId = row.station_id as string;
      currentStationIds.add(stationId);

      // If a simulator is already running for this station_id but its cached
      // css_stations.id no longer matches the row in the database, the row was
      // deleted and recreated under us (e.g. seed truncate, a manual DELETE).
      // The simulator's in-memory config.id is now stale and every css_*
      // INSERT keyed on it will fail with FK violation. Stop the stale
      // instance so the boot path below recreates it with the fresh id.
      const existing = this.simulators.get(stationId);
      const started = this.startedIdentity.get(stationId);
      if (existing != null) {
        if (started != null && started !== stationIdentity(row, stationId).key) {
          // The station row now holds another model or serial number: restart,
          // or the next BootNotification reports the old ones and writes them back.
          console.log(
            `[simulator-manager] Model or serial number changed for ${stationId}, restarting`,
          );
        } else if (
          this.startedDeviceProfile.has(stationId) &&
          this.startedDeviceProfile.get(stationId) !== variantOf(row)
        ) {
          console.log(`[simulator-manager] Device profile changed for ${stationId}, restarting`);
        } else if (existing.cssStationId === (row.id as string)) {
          // Same station still running. Leave healthy ones alone; restart one
          // that jammed during a cold-start storm (booted but never finished
          // its StatusNotification sweep), which otherwise sits with its
          // connectors stuck at the seeded Unavailable forever.
          if (existing.isReady()) {
            this.healAttempts.delete(stationId);
            continue;
          }
          const stuck =
            healedThisTick < MAX_HEAL_PER_TICK &&
            isStationStuck({
              ready: existing.isReady(),
              notReadyMs: existing.getNotReadyMs(),
              bootStatus: existing.getBootStatus(),
              healAttempts: this.healAttempts.get(stationId) ?? 0,
              offline: existing.isOffline(),
              connected: existing.isConnected,
            });
          if (!stuck) continue;
          healedThisTick++;
          const attempt = (this.healAttempts.get(stationId) ?? 0) + 1;
          this.healAttempts.set(stationId, attempt);
          console.log(
            `[simulator-manager] Self-healing stuck station ${stationId} (attempt ${String(attempt)}/${String(MAX_HEAL_ATTEMPTS)}, bootStatus=${existing.getBootStatus() ?? 'null'}, notReady=${String(Math.round(existing.getNotReadyMs() / 1000))}s)`,
          );
        } else {
          console.log(
            `[simulator-manager] css_stations.id changed for ${stationId} (${existing.cssStationId} -> ${row.id as string}), restarting`,
          );
        }
        try {
          await existing.stop();
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`[simulator-manager] Error stopping stale simulator ${stationId}: ${msg}`);
        }
        this.clockAlignedScheduler.unregister(stationId);
        this.simulators.delete(stationId);
      }

      await this.startStation(row, evsesByStation);
    }

    // Stop simulators for stations no longer in DB or disabled
    for (const [stationId, sim] of this.simulators) {
      if (!currentStationIds.has(stationId) && !this.startedOnCommand.has(stationId)) {
        try {
          await sim.stop();
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`[simulator-manager] Error stopping simulator ${stationId}: ${msg}`);
        }
        this.clockAlignedScheduler.unregister(stationId);
        this.simulators.delete(stationId);
        this.healAttempts.delete(stationId);
        this.startedIdentity.delete(stationId);
        this.startedDeviceProfile.delete(stationId);
        console.log(`[simulator-manager] Stopped simulator: ${stationId}`);
      }
    }
  }

  // Starts one station from its css_stations row, or joins the start already in
  // flight. The sync and a Come Online both start stations here.
  private startStation(
    row: postgres.Row,
    evsesByStation: StationRows['evsesByStation'],
  ): Promise<StartOutcome> {
    const stationId = row.station_id as string;
    const pending = this.starting.get(stationId);
    if (pending != null) return pending;
    const run = this.startStationOnce(stationId, row, evsesByStation).finally(() => {
      this.starting.delete(stationId);
    });
    this.starting.set(stationId, run);
    return run;
  }

  private async startStationOnce(
    stationId: string,
    row: postgres.Row,
    evsesByStation: StationRows['evsesByStation'],
  ): Promise<StartOutcome> {
    const targetUrl = row.target_url as string;

    // Only the OCPP server: a stored URL on another origin would get the
    // station password or certificate.
    // A member's target may also be its Local Controller (the CSMS moved it there).
    const memberUrl = await readMemberControllerUrl(this.sql, stationId);
    if (!isAllowedSimulatorTarget(targetUrl, [...simulatorServerUrls(), memberUrl])) {
      if (!this.refusedTargets.has(stationId)) {
        this.refusedTargets.add(stationId);
        logger.warn(
          { stationId, targetUrl },
          'Simulator target is not the OCPP server; the station is not started',
        );
      }
      return 'target_refused';
    }
    this.refusedTargets.delete(stationId);

    // Verify TLS reachability before attempting connection. Retry every
    // cycle so a TLS server coming online is picked up without restarting
    // CSS -- with a short negative-cache TTL so we don't open a 3s probe
    // every 5s for every unreachable station while the TLS server is down.
    // The probe does not verify the certificate; the station's OcppClient
    // does (see tls-probe.ts).
    if (targetUrl.startsWith('wss://')) {
      const cachedFailureExpiresAt = this.tlsProbeFailureCache.get(targetUrl);
      const isCachedFailure = cachedFailureExpiresAt != null && cachedFailureExpiresAt > Date.now();
      if (isCachedFailure) {
        return 'tls_unreachable';
      }
      const reachable = await isTlsReachable(targetUrl);
      if (!reachable) {
        this.tlsProbeFailureCache.set(targetUrl, Date.now() + TLS_PROBE_FAILURE_TTL_MS);
        console.log(
          `[simulator-manager] TLS server ${targetUrl} not reachable, will retry in ${String(TLS_PROBE_FAILURE_TTL_MS / 1000)}s (${stationId})`,
        );
        return 'tls_unreachable';
      }
      // Reachable now: clear any stale negative-cache entry so future
      // probes of the same URL don't get short-circuited.
      this.tlsProbeFailureCache.delete(targetUrl);
    }

    // One cycle can run for minutes while thousands of stations start one by
    // one, so the row read at its start may be stale by now: a model or serial
    // number corrected since then would be reported old in the BootNotification
    // and written back by the CSMS, leaving no change for the next poll to see.
    const current = await this.readStationIdentityRow(stationId, row);
    const identity = stationIdentity(current, stationId);
    const stationPk = row.id as string;
    const passwordVal = row.password as string | null;
    const securityProfileVal = row.security_profile as number;
    const rowClientCert = row.client_cert as string | null;
    const rowClientKey = row.client_key as string | null;
    const rowCaCert = row.ca_cert as string | null;
    // SP3 stations need a client cert + key to connect. Helm and CDK
    // deployments wire SP3 secrets in via env (CSS_CLIENT_CERT[_PEM] etc.)
    // because storing each PEM in css_stations is awkward in templated
    // infra. Fall back to the env-supplied bundle when the row's cert
    // columns are NULL; the per-row PEMs still win when explicitly set.
    const envBundle = securityProfileVal === 3 ? getEnvCertBundle() : null;
    const clientCertVal = rowClientCert ?? envBundle?.clientCert ?? null;
    const clientKeyVal = rowClientKey ?? envBundle?.clientKey ?? null;
    const caCertVal = rowCaCert ?? envBundle?.caCert ?? null;
    const rowProtocol = row.ocpp_protocol as string | null;
    const ocppProtocol: OcppProtocol = isOcpp2x(rowProtocol) ? rowProtocol : 'ocpp1.6';
    const simCard = await readStationSim(this.sql, stationId, {
      iccid: (row.iccid as string | null | undefined) ?? null,
      imsi: (row.imsi as string | null | undefined) ?? null,
    });
    const config: StationConfig = {
      id: stationPk,
      stationId,
      ocppProtocol,
      securityProfile: securityProfileVal,
      targetUrl: row.target_url as string,
      vendorName: (current['vendor_name'] as string | null) ?? 'EVtivity',
      model: identity.model,
      serialNumber: identity.serialNumber,
      firmwareVersion: (current['firmware_version'] as string | null) ?? '1.0.0',
      evses: evsesByStation.get(stationPk) ?? [],
      ...(deviceProfileOf(row) != null ? { deviceProfile: deviceProfileOf(row) as string } : {}),
      ...(isCertificateBehavior(row['certificate_behavior'])
        ? { certificateBehavior: row['certificate_behavior'] }
        : {}),
      ...(Array.isArray(row['root_behaviors'])
        ? { rootBehaviors: row['root_behaviors'].filter(isRootBehavior) }
        : {}),
      ...(passwordVal != null ? { password: passwordVal } : {}),
      ...(clientCertVal != null ? { clientCert: clientCertVal } : {}),
      ...(clientKeyVal != null ? { clientKey: clientKeyVal } : {}),
      ...(caCertVal != null ? { caCert: caCertVal } : {}),
      ...simCard,
      reconnectSpreadMs: FLEET_RECONNECT_SPREAD_MS,
    };

    const sim = this.makeSimulator(config, this.sql);
    try {
      // Add to map BEFORE start() to prevent duplicate creation during async boot
      this.simulators.set(stationId, sim);
      this.startedIdentity.set(stationId, identity.key);
      this.startedDeviceProfile.set(stationId, variantOf(row));
      await sim.start();
      this.clockAlignedScheduler.register(sim);
      console.log(`[simulator-manager] Started simulator: ${stationId}`);
      return 'started';
    } catch (err: unknown) {
      // Remove from map on failure so it can be retried next sync. Stop it
      // first: its client keeps retrying the connection in the background,
      // and the next sync starts a fresh simulator for the station.
      this.simulators.delete(stationId);
      this.startedIdentity.delete(stationId);
      this.startedDeviceProfile.delete(stationId);
      await sim.stop().catch(() => {});
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`[simulator-manager] Failed to start simulator ${stationId}: ${msg}`);
    }
    return 'start_failed';
  }

  private async dispatchAction(
    sim: StationSimulator,
    action: string,
    params: Record<string, unknown>,
    commandId?: string,
  ): Promise<void> {
    let resultData: Record<string, unknown> | undefined;
    try {
      switch (action) {
        case 'plugIn': {
          const ev = params.ev as PluggedInEv | undefined;
          if (ev == null) {
            await sim.plugIn(params.evseId as number);
            break;
          }
          const autocharge = await sim.plugInEv(params.evseId as number, ev);
          if (autocharge != null) resultData = { autocharge };
          break;
        }
        case 'authorize':
          await sim.authorize(
            params.evseId as number,
            params.idToken as string,
            params.tokenType as string,
          );
          break;
        case 'startCharging': {
          const txId = await sim.startCharging(
            params.evseId as number,
            params.idToken as string,
            params.tokenType as string,
          );
          resultData = { transactionId: txId };
          break;
        }
        case 'stopCharging':
          await sim.stopCharging(params.evseId as number, params.reason as string);
          break;
        case 'unplug':
          await sim.unplug(params.evseId as number);
          break;
        case 'suspendCharging':
          await sim.suspendCharging(params.evseId as number, params.by as 'EV' | 'EVSE');
          break;
        case 'resumeCharging':
          await sim.resumeCharging(params.evseId as number);
          break;
        case 'evFull':
          await sim.evFull(params.evseId as number);
          break;
        case 'setSignalStrength':
          sim.setSignalStrength(params.dbm as number);
          break;
        case 'powerCycle': {
          const powerOffMs = (params.powerOffMs as number | undefined) ?? 0;
          if (params.preserveTransactions === false) {
            await sim.simulatePowerCycle('PowerLoss', powerOffMs);
          } else {
            await sim.simulatePowerCyclePreserveTransactions(powerOffMs);
          }
          break;
        }
        case 'createPncEv':
          resultData = await sim.createPncEv(
            params.evseId as number,
            (params.edition as 2 | 20 | undefined) ?? 2,
          );
          break;
        case 'installPncContract':
          resultData = await sim.installPncContract(params.evseId as number);
          break;
        case 'updatePncContract':
          resultData = await sim.updatePncContract(params.evseId as number);
          break;
        case 'authorizePnc':
          resultData = await sim.authorizePnc(params.evseId as number);
          break;
        case 'startPncCharging': {
          const txId = await sim.startPncCharging(params.evseId as number);
          resultData = { transactionId: txId };
          break;
        }
        case 'injectFault':
          await sim.injectFault(
            params.evseId as number,
            params.errorCode as string,
            (params.mode as 'end' | 'suspend' | undefined) ?? 'end',
          );
          break;
        case 'clearFault':
          await sim.clearFault(params.evseId as number);
          break;
        case 'securityEvent':
          // Station-reported time: now. The type was checked by the API against
          // the station's OCPP version (securityEventTypesFor).
          await sim.sendSecurityEventNotification(
            params.type as string,
            undefined,
            params.techInfo as string | undefined,
          );
          break;
        case 'reservationReply':
          sim.setNextReservationReply(params.reply as ReservationReply);
          break;
        case 'goOffline':
          await sim.goOffline();
          break;
        case 'comeOnline':
          await sim.comeOnline();
          break;
        case 'rebootStation':
          await sim.rebootStation();
          break;
        case 'sendBootNotification':
          await sim.sendBootNotification(params.reason as string);
          break;
        case 'sendHeartbeat':
          await sim.sendHeartbeat();
          break;
        case 'sendStatusNotification':
          await sim.dispatchStatusNotification(
            params.evseId as number,
            params.connectorId as number,
            params.status as string,
            params.errorCode as string | undefined,
          );
          break;
        case 'sendMeterValues':
          await sim.sendMeterValues(
            params.evseId as number,
            params.sampledValues as Array<Record<string, unknown>> | undefined,
            params.transactionId as string | undefined,
          );
          break;
        case 'sendFirmwareStatusNotification':
          await sim.sendFirmwareStatusNotification(
            params.status as string,
            params.requestId as number | undefined,
          );
          break;
        case 'sendDataTransfer':
          await sim.sendDataTransfer(
            params.vendorId as string,
            params.messageId as string,
            params.data as string,
          );
          break;
        // OCPP 2.1 only actions
        case 'sendTransactionEvent': {
          const txOpts: Record<string, unknown> = {
            triggerReason: params.triggerReason,
            transactionId: params.transactionId,
          };
          if (params.chargingState != null) txOpts['chargingState'] = params.chargingState;
          if (params.stoppedReason != null) txOpts['stoppedReason'] = params.stoppedReason;
          if (params.idToken != null) txOpts['idToken'] = params.idToken;
          if (params.tokenType != null) txOpts['tokenType'] = params.tokenType;
          if (params.seqNo != null) txOpts['seqNo'] = params.seqNo;
          if (params.meterValue != null) txOpts['meterValue'] = params.meterValue;
          await sim.sendTransactionEvent(
            params.evseId as number,
            params.eventType as 'Started' | 'Updated' | 'Ended',
            txOpts as { triggerReason: string; transactionId: string },
          );
          break;
        }
        case 'sendLogStatusNotification':
          await sim.sendLogStatusNotification(
            params.status as string,
            params.requestId as number | undefined,
          );
          break;
        case 'sendSecurityEventNotification':
          await sim.sendSecurityEventNotification(
            params.type as string,
            params.timestamp as string,
            params.techInfo as string | undefined,
          );
          break;
        case 'sendNotifyEvent':
          await sim.sendNotifyEvent(
            params.eventData as Record<string, unknown>[],
            params.seqNo as number | undefined,
            params.tbc as boolean | undefined,
          );
          break;
        case 'sendNotifyReport':
          await sim.sendNotifyReport(params.requestId as number);
          break;
        case 'sendNotifyMonitoringReport':
          await sim.sendNotifyMonitoringReport(
            params.requestId as number,
            params.monitor as Array<Record<string, unknown>>,
          );
          break;
        case 'sendNotifyChargingLimit':
          await sim.sendNotifyChargingLimit(
            params.chargingLimit as Record<string, unknown>,
            params.chargingSchedule as Array<Record<string, unknown>> | undefined,
          );
          break;
        case 'sendNotifyEVChargingNeeds':
          await sim.sendNotifyEVChargingNeeds(
            params.evseId as number,
            params.chargingNeeds as Record<string, unknown>,
          );
          break;
        case 'sendClearedChargingLimit':
          await sim.sendClearedChargingLimit(
            params.chargingLimitSource as string,
            params.evseId as number | undefined,
          );
          break;
        case 'sendReservationStatusUpdate':
          await sim.sendReservationStatusUpdate(
            params.reservationId as number,
            params.reservationUpdateStatus as string,
          );
          break;
        case 'sendNotifyDisplayMessages':
          await sim.sendNotifyDisplayMessages(
            params.requestId as number,
            params.messageInfo as Array<Record<string, unknown>>,
          );
          break;
        case 'sendNotifyCustomerInformation':
          await sim.sendNotifyCustomerInformation(
            params.requestId as number,
            params.data as string,
          );
          break;
        case 'sendSignCertificate':
          await sim.sendSignCertificate(
            params.csr as string,
            params.certificateType as string | undefined,
          );
          break;
        case 'sendGetCertificateStatus':
          await sim.sendGetCertificateStatus(params.ocspRequestData as Record<string, unknown>);
          break;
        case 'sendGetTransactionStatus':
          await sim.sendGetTransactionStatus(params.transactionId as string | undefined);
          break;
        case 'sendReportChargingProfiles':
          await sim.sendReportChargingProfiles(
            params.requestId as number,
            params.chargingProfile as Array<Record<string, unknown>>,
            params.evseId as number,
            params.chargingLimitSource as string | undefined,
          );
          break;
        case 'sendNotifyEVChargingSchedule':
          await sim.sendNotifyEVChargingSchedule(
            params.timeBase as string,
            params.evseId as number,
            params.chargingSchedule as Record<string, unknown>,
          );
          break;
        case 'sendNotifySettlement':
          await sim.sendNotifySettlement(params);
          break;
        case 'sendNotifyPriorityCharging':
          await sim.sendNotifyPriorityCharging(
            params.transactionId as string,
            params.activated as boolean,
          );
          break;
        case 'sendNotifyAllowedEnergyTransfer':
          await sim.sendNotifyAllowedEnergyTransfer(
            params.allowedEnergyTransfer as string[],
            params.transactionId as string | undefined,
          );
          break;
        case 'sendGet15118EVCertificate':
          await sim.sendGet15118EVCertificate(
            params.iso15118SchemaVersion as string,
            params.action as string,
            params.exiRequest as string,
          );
          break;
        case 'sendGetCertificateChainStatus':
          await sim.sendGetCertificateChainStatus(params);
          break;
        case 'sendPublishFirmwareStatusNotification':
          await sim.sendPublishFirmwareStatusNotification(
            params.status as string,
            params.requestId as number | undefined,
          );
          break;
        case 'sendNotifyPeriodicEventStream':
          await sim.sendNotifyPeriodicEventStream(params);
          break;
        case 'sendNotifyDERAlarm':
          await sim.sendNotifyDERAlarm(params);
          break;
        case 'sendNotifyDERStartStop':
          await sim.sendNotifyDERStartStop(params);
          break;
        case 'sendReportDERControl':
          await sim.sendReportDERControl(params);
          break;
        case 'sendBatterySwap':
          await sim.sendBatterySwap(params);
          break;
        case 'sendPullDynamicScheduleUpdate':
          await sim.sendPullDynamicScheduleUpdate(params.chargingProfileId as number);
          break;
        case 'sendVatNumberValidation':
          await sim.sendVatNumberValidation(
            params.vatNumber as string,
            params.evseId as number | undefined,
          );
          break;
        // OCPP 1.6 only
        case 'sendStartTransaction':
          await sim.sendStartTransaction(params.connectorId as number, params.idTag as string);
          break;
        case 'sendStopTransaction':
          await sim.sendStopTransaction(
            params.transactionId as number,
            params.meterStop as number,
            params.reason as string | undefined,
          );
          break;
        case 'sendDiagnosticsStatusNotification':
          await sim.sendDiagnosticsStatusNotification(params.status as string);
          break;
        case 'sendAuthorize':
          await sim.sendAuthorize(params.idToken as string, params.tokenType as string);
          break;
        default:
          console.log(`[simulator-manager] Unknown action: ${action}`);
          await this.publishResult(commandId, false, `Unknown action: ${action}`);
          return;
      }
      await this.publishResult(commandId, true, undefined, resultData);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`[simulator-manager] Error dispatching ${action} to ${sim.stationId}: ${msg}`);
      await this.publishResult(commandId, false, msg);
    }
  }
}

type IdentityRow = Record<string, unknown>;

/** The device profile a css_stations row names, or null. */
function deviceProfileOf(row: Record<string, unknown>): string | null {
  const value = row['device_profile'];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The device profile and the certificate and root behaviors a simulator runs with: a change restarts it. */
function variantOf(row: Record<string, unknown>): string {
  return JSON.stringify([
    deviceProfileOf(row),
    row['certificate_behavior'] ?? null,
    row['root_behaviors'] ?? null,
  ]);
}

/** The model and serial number a simulator reports for a station row. */
function stationIdentity(
  row: Record<string, unknown>,
  stationId: string,
): { model: string; serialNumber: string; key: string } {
  const model = (row['model'] as string | null) ?? 'CSS-1000';
  const stored = row['serial_number'] as string | null;
  const serialNumber = stored == null ? defaultSerialNumber(stationId) : bootSerialNumber(stored);
  return { model, serialNumber, key: JSON.stringify([model, serialNumber]) };
}
