// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import postgres from 'postgres';
import type { EventBus, DomainEvent, PubSubClient, ConnectionRegistry } from '@evtivity/lib';

// postgres-js `sql.json` takes a strict JSONValue (objects whose values are JSONValue,
// not `unknown`). We hand it OCPP payloads typed loosely as Record<string, unknown>;
// the values are always JSON-serializable at runtime, so we widen via this helper.
type JSONValue = Parameters<postgres.Sql['json']>[0];
// The shared client sends a string under jsonb as JSON text unchanged (Drizzle and
// `${text}::jsonb` hand it text), so a payload that is itself a string is encoded here.
/** Two readings of one moment may differ by this much (100 Wh: a second at 360 kW). */
const SAME_MOMENT_WH = 100;

const asJson = (v: unknown): JSONValue =>
  typeof v === 'string' ? JSON.stringify(v) : (v as JSONValue);
const sessionChargingKind = (v: unknown): 'ac' | 'dc' | null =>
  v === 'ac' || v === 'dc' ? v : null;
import {
  BOOT_TRANSACTION_RUNNING_STATUSES,
  NOT_IDLE_BY_CAR_STATUSES,
  isStatusIn,
  statusOfOcpp,
} from '@evtivity/lib/charger-status';
import { statusListSql } from '@evtivity/lib/charger-status/sql';
import {
  energyLimitReached,
  client,
  isSplitBillingEnabled,
  getOfflineCommandTtlHours,
  getDataPlanValues,
  readStationDataPlans,
  writeAudit,
  FIRMWARE_UPDATE_TERMINAL_STATUSES,
  FIRMWARE_UPDATE_REFUSED_RESPONSES,
  FIRMWARE_STATUS_TO_CAMPAIGN_STATION,
  applyFirmwareCampaignStationStatus,
  rejectFirmwareUpdate,
  markFirmwareUpdateAccepted,
  markFirmwareUpdateTimedOut,
  recordLateFirmwareReport,
  failCanceledFirmwareCampaignUpdates,
  dispatchPendingFirmwareCampaigns,
  stationAuditLog,
  isAutoDisableOnCriticalEnabled,
  applyConnectorStatus,
  clearStationFirmwareInstalling,
  setStationDisabled,
  setStationFirmwareState,
  setStationReportedStatus,
  startStatusOrderingEpoch,
  resolveStationTariff,
  priceSessionAt,
  storeRunningCost,
  chargeUnderLimits,
  switchTariffSegment,
  judgeSessionTime,
  measureSession,
  applySessionMeterSummary,
  eventTimeAtMostNow,
  sendSessionTariffChange,
  pgConstraintName,
  pgErrorCode,
  PG_FOREIGN_KEY_VIOLATION,
  alertStationWatchersIfAvailable,
  recordStationRateUnit,
  type StationLimitEvent,
  recordPhaseToUseRefused,
  getSimGeneralSettings,
  isSimProviderSwitchOn,
  markSitePlanStale,
} from '@evtivity/database';
import {
  isRoamingEnabled,
  recordSessionPhases,
  recordAllocationEntryReply,
} from '@evtivity/database';
import type { MoneyLimitKind, LoadAllocationReply } from '@evtivity/database';
import { phasesFromReadings } from '@evtivity/load-rules/ev-phases';
import { getSecuritySeverity } from '@evtivity/lib/security-severity';
import { paymentContext } from '../lib/payments.js';
import { reportedCharacteristics, upsertStationConfiguration } from './station-configurations.js';
import { CACHE_MAX_SIZE } from './projection-support/ttl-cache.js';
import {
  applyFirmwarePublicationStatus,
  publishFirmwareCommandOutcome,
} from './firmware-publication.js';
import { createProjectionLookups } from './projection-support/lookups.js';
import { SiteRowQueue, siteRowConcurrency } from './site-row-queue.js';
import { createProjectionNotifier } from './projection-support/notify.js';
import type { ProjectionDeps } from './projection-support/context.js';
import {
  trackRunningFleetCreditNotices,
  trackRunningUsageLimitNotices,
} from './session-lifecycle/payment-gate.js';
import {
  ceilingStopReason,
  costLimitReported,
  repeatSessionStop,
  stopSessionForPayment,
} from './session-lifecycle/payment-stop.js';
import { createRefusedStopRetry } from './session-lifecycle/refused-stop-retry.js';
import { arrivalOfEvent, judgedText, newestTimestamp } from './station-queue.js';
import { projectNotifySettlement, settleTransactionEnded } from './session-lifecycle/settlement.js';
import { reusedTransaction } from './session-lifecycle/reused-transaction.js';
import { FLEET_CREDIT_THROTTLE_MS, FleetCreditThrottle } from '@evtivity/payments';
import { CostUpdatedThrottle } from './session-lifecycle/state.js';
import {
  isFreeToPaidSwitch,
  runDuePaymentGate,
  runSegmentPaymentGate,
  sessionStartTariff,
} from './session-lifecycle/segment-payment-gate.js';
import type { SessionLifecycleState } from './session-lifecycle/state.js';
import { TransactionProjector } from './session-lifecycle/transaction-projector.js';
import {
  clearBootCheck,
  markSessionsForBootCheck,
  startBootLostWait,
} from './session-lifecycle/boot-lost-sessions.js';
import { getString } from './projection-support/payload.js';
import {
  createFollowReadingLedger,
  createFollowReadingRefusals,
  createFollowReadingRetries,
  forgetFollowReadingStation,
  requestFollowReading,
} from './load-management-follow-reading.js';
import type { EvseLimitTarget } from '@evtivity/load-rules/load-limit-views';
import { SESSION_ENDED_BY_CSMS } from './csms-session-end.js';
import {
  buildDataPlanCommands,
  createLogger,
  DEFAULT_DATA_PLAN,
  iccidChanged,
  isOcpp21,
  isOcpp2x,
  LIVENESS_WRITE_INTERVAL_SECONDS,
  isStationMessageSlot,
  OCPP_COMMAND_TIMEOUT_MS,
} from '@evtivity/lib';
import {
  OCPP_NOTIFICATION_EVENT_TYPES,
  chargingProfileClearCriteria,
  chargingProfileClearFilter,
  publishOcppCommand,
} from '@evtivity/lib';
import { noteStationStart } from '@evtivity/services/charger-server-roots';
import { enqueueMaintenanceFanout } from '@evtivity/services/maintenance.service';
import { enqueueStationRefresh } from '@evtivity/services/station-message.service';
import { pushFreeVendOnReady } from '@evtivity/services/free-vend-push';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { markStationLimitChecksOutOfDate } from '@evtivity/services/station-limit-check-marks';
import {
  attachStationSimOnBoot,
  closeStationAttachmentOnIccidChange,
} from '@evtivity/services/sim-inventory.service';
import {
  LOCAL_CONTROLLER_UNREGISTERED_EVENT,
  notifyLocalControllerOperators,
} from '@evtivity/services/local-controller-alerts';
import {
  recordLowSignalMonitorFailure,
  recordLowSignalMonitorReport,
  recordLowSignalMonitorResults,
  recordLowSignalReportResult,
  syncStationLowSignalMonitor,
} from '@evtivity/services/station-signal-monitor.service';
import {
  LOAD_MANAGEMENT_PROFILE_ID,
  LOAD_MANAGEMENT_STACK_LEVEL,
  clearRemovesDefaultProfiles,
  clearRemovesLoadManagementProfile,
  isLoadManagementProfile,
  isLoadManagementCreditProfile,
  loadManagementProfileId,
  profileRateUnit,
} from '@evtivity/load-rules/load-management-profiles';
import { ALL_TEMPLATES_DIRS, dispatchOcppNotification } from './notification-dispatcher.js';
import {
  projectReservationStatusUpdate,
  projectReserveNowResult,
  projectStationOutageHolds,
} from './reservation-projections.js';
import { TransactionBuffer } from './transaction-buffer.js';
import { projectionLane, projectionQueueFor, type LaneBound } from './projection-queue.js';
import { MESSAGE_LOG_MAX_PENDING_PER_LANE } from './message-log.js';
import {
  PROJECTION_RETRY_DEFAULTS,
  runProjectionWithRetry,
  TRANSACTION_RETRY,
} from './projection-retry.js';
import type { ProjectionAttempt } from './projection-retry.js';
import { SERVER_SHUTDOWN_DISCONNECT_REASON } from './graceful-shutdown.js';
import { drainOfflineCommandQueue, returnRefusedCommand } from './offline-queue-drain.js';
import {
  InventoryReportRequester,
  recordInventoryReportAnswer,
  recordInventoryReportPart,
} from './inventory-report.js';
import { LocalControllerOfflineGrouping } from './local-controller-offline.js';
import {
  flagUnregisteredLocalController,
  reportsLocalController,
  syncLocalControllerAfterBoot,
} from './local-controller.js';
import {
  registerEntry,
  DEFAULT_LOCATION,
  DEFAULT_MEASURAND,
  applyMultiplier,
  energyToWh,
  isFlatEnergyReading,
  overallValue,
  phaseCurrentReadings,
  readingSummary,
  sampledNumber,
} from './meter-units.js';
import { noteStationRestart } from './middleware/station-passwords.js';
import type { PhaseSample, RegisterSample } from './meter-units.js';

// OCPP 2.1 ConnectorType variable values (Connector component) to the
// canonical UI labels used in connectors.connector_type. Values not in this
// map are passed through unchanged so vendor-specific plug names remain
// visible to operators on the connectors tab and stations list. cGBT-DC
// passes through: `GBT` without a maximum power reads AC (isDcConnector), so
// mapping it would price a GB/T DC charger with the AC tariffs.
const OCPP_CONNECTOR_TYPE_MAP: Record<string, string> = {
  cCCS1: 'CCS1',
  cCCS2: 'CCS2',
  cType1: 'Type1',
  cType2: 'Type2',
  cChaoJi: 'CHAdeMO',
  'cG105-2019': 'CHAdeMO',
  cTesla: 'NACS',
  'cGBT-AC': 'GBT',
};

function mapOcppConnectorType(value: string): string {
  return OCPP_CONNECTOR_TYPE_MAP[value] ?? value;
}

/**
 * Events the station deletes its copy of once they are answered, stored before
 * the answer (`requirePersisted`): their projection keeps trying for about a
 * minute, since nobody sends them again.
 */
const STORED_BEFORE_ANSWER_EVENTS: ReadonlySet<string> = new Set([
  'ocpp.TransactionEvent',
  'ocpp.NotifySettlement',
]);

export interface ProjectionOptions {
  registry?: ConnectionRegistry;
  instanceId?: string;
  /** How long a member's offline notice waits for its controller's own disconnect (tests shorten it). */
  localControllerOfflineWindowMs?: number;
}

/** A row of charging profiles a station reported before, taken out of the table. */
interface RemovedProfileRow {
  evse_id: number | null;
  profile_data: unknown;
  created_at: string;
}

export function registerProjections(
  eventBus: EventBus,
  pubsub: PubSubClient,
  options?: ProjectionOptions,
): void {
  const registry = options?.registry ?? null;
  const instanceId = options?.instanceId ?? null;
  const sql = client;
  const logger = createLogger('event-projections');

  const lookups = createProjectionLookups(sql);
  const inventoryReports = new InventoryReportRequester({
    sql,
    logger,
    send: (stationOcppId, action, payload, version, sendOptions) =>
      sendOcppCommandAndWait(stationOcppId, action, payload, version, { ...sendOptions, pubsub }),
  });
  const notify = createProjectionNotifier({ sql, eventBus, pubsub, logger });
  const siteRows = new SiteRowQueue({
    sql,
    lookups,
    logger,
    track: (work) => eventBus.track(work),
    maxConcurrent: siteRowConcurrency(sql.options.max),
  });
  const localControllerOffline = new LocalControllerOfflineGrouping({
    sql,
    logger,
    templatesDirs: ALL_TEMPLATES_DIRS,
    windowMs: options?.localControllerOfflineWindowMs,
  });
  const deps: ProjectionDeps = {
    sql,
    eventBus,
    pubsub,
    logger,
    // Each payment step names itself (withPaymentActor); this is the fallback.
    payments: paymentContext(logger, { actor: 'ocpp', actorLabel: 'event-projections' }),
    lookups,
    notify,
    siteRows,
  };

  // Per-station debounce for maintenance re-assert publishes. 30s: long enough
  // to collapse a flapping connection or a fleet-wide reconnect wave into one
  // fan-out job per station, short enough that a genuine reboot-and-rejoin
  // still gets re-asserted promptly.
  const REASSERT_DEBOUNCE_MS = 30_000;
  const reassertDebounceStore = new Map<string, number>();
  const reassertDebounce = {
    get(key: string): true | undefined {
      const expiresAt = reassertDebounceStore.get(key);
      if (expiresAt == null) return undefined;
      if (Date.now() > expiresAt) {
        reassertDebounceStore.delete(key);
        return undefined;
      }
      return true;
    },
    set(key: string): void {
      if (reassertDebounceStore.size >= CACHE_MAX_SIZE && !reassertDebounceStore.has(key)) {
        const firstKey = reassertDebounceStore.keys().next().value;
        if (firstKey != null) reassertDebounceStore.delete(firstKey);
      }
      reassertDebounceStore.set(key, Date.now() + REASSERT_DEBOUNCE_MS);
    },
  };

  // Per-station debounce for the boot-time OCPP config push. A reconnect
  // storm (server restart, crash loop) re-boots the whole fleet within
  // seconds; re-pushing 5-7 config commands per station each time multiplies
  // the storm. A station that legitimately reboots twice inside the window
  // skips the second push. The Free Vend template is not part of it: it goes
  // out once per switch on station.Ready (free-vend-push.ts).
  const BOOT_CONFIG_DEBOUNCE_MS = 10 * 60_000;
  const bootConfigDebounceStore = new Map<string, number>();
  function bootConfigRecentlyPushed(stationOcppId: string): boolean {
    const expiresAt = bootConfigDebounceStore.get(stationOcppId);
    if (expiresAt != null && Date.now() <= expiresAt) return true;
    if (expiresAt != null) bootConfigDebounceStore.delete(stationOcppId);
    return false;
  }
  function markBootConfigPushed(stationOcppId: string): void {
    if (
      bootConfigDebounceStore.size >= CACHE_MAX_SIZE &&
      !bootConfigDebounceStore.has(stationOcppId)
    ) {
      const firstKey = bootConfigDebounceStore.keys().next().value;
      if (firstKey != null) bootConfigDebounceStore.delete(firstKey);
    }
    bootConfigDebounceStore.set(stationOcppId, Date.now() + BOOT_CONFIG_DEBOUNCE_MS);
  }

  // CostUpdated dispatch throttle per session. Every MeterValues whose cost
  // changes (even by 1 cent) would otherwise publish a CostUpdated command,
  // producing ~6/min per active session. At 2000 sessions that is 12k
  // commands/min, drowning the pub/sub layer and the station&#39;s OCPP queue.
  // Cap to one dispatch per session per 30 seconds; the prior "no-change"
  // guard still skips when cost is identical, so we only throttle the
  // chatter, not real updates.
  const COST_UPDATED_THROTTLE_MS = 30_000;
  // Energy limit read, or the resend of its stop: once a minute per session.
  const ENERGY_LIMIT_THROTTLE_MS = 60_000;

  // The EventBus fires handlers with `void Promise.allSettled(...)`, so in-flight
  // promises accumulate without backpressure. With 2000+ stations sending MeterValues
  // every 10s, that is ~200 events/sec. If DB queries slow down, promises pile up
  // until OOM.
  //
  // Fix: per-station sequential queue. Events from the same station are processed
  // one at a time in order. Different stations run in parallel. This bounds total
  // concurrency to the number of active stations and preserves event ordering.
  // Each lane (a station, or a transaction as station plus transactionId, since
  // a transactionId is unique per station only) gets a sequential promise chain
  // (projection-queue.ts, shared with handlers that wait for projected state).
  // The session projection state: buffered out-of-order transaction events,
  // the projection queue, and the CostUpdated throttle (built in this order,
  // the buffer's cleanup timer before the queue's).
  const state: SessionLifecycleState = {
    txBuffer: new TransactionBuffer({ logger }),
    projectionQueue: projectionQueueFor(eventBus),
    costUpdated: new CostUpdatedThrottle(COST_UPDATED_THROTTLE_MS),
    fleetCredit: new FleetCreditThrottle(FLEET_CREDIT_THROTTLE_MS),
    energyLimit: new CostUpdatedThrottle(ENERGY_LIMIT_THROTTLE_MS),
    reusedIdStops: new Map(),
  };
  const projector = new TransactionProjector(deps, state, projectMeterValues);

  function enqueueForStation(
    id: string,
    work: () => Promise<void>,
    bound?: LaneBound,
  ): Promise<void> {
    return state.projectionQueue.enqueue(id, work, bound);
  }

  // `retryOnConnectionError`: the projection runs again (projection-retry.ts)
  // when it failed because the database connection was lost, as in a reconnect
  // storm after an OCPP restart. Only for handlers that are safe to run again
  // from the start: idempotent statements, and `attempt.once` / `attempt.memo`
  // for the steps that are not. The retry runs inside the queued work, so later
  // events of the lane wait for it and keep their order.
  function safeSubscribe(
    eventType: string,
    handler: (event: DomainEvent, attempt: ProjectionAttempt) => Promise<void>,
    options: { retryOnConnectionError?: boolean; maxPendingPerLane?: number } = {},
  ): void {
    const retryOptions =
      options.retryOnConnectionError !== true
        ? { ...PROJECTION_RETRY_DEFAULTS, maxAttempts: 1 }
        : STORED_BEFORE_ANSWER_EVENTS.has(eventType)
          ? TRANSACTION_RETRY
          : PROJECTION_RETRY_DEFAULTS;
    eventBus.subscribe(eventType, (event: DomainEvent) => {
      const stationId =
        typeof event.payload.stationId === 'string' ? event.payload.stationId : event.aggregateId;
      const bound =
        options.maxPendingPerLane != null
          ? { kind: eventType, maxPending: options.maxPendingPerLane }
          : undefined;
      return enqueueForStation(
        projectionLane(event),
        async () => {
          let attempts = 1;
          try {
            await runProjectionWithRetry((attempt) => handler(event, attempt), {
              ...retryOptions,
              onRetry: ({ attempt, delayMs, err }) => {
                attempts = attempt + 1;
                logger.warn(
                  {
                    eventType,
                    stationId,
                    attempt,
                    delayMs,
                    errorCode: pgErrorCode(err),
                    error: err instanceof Error ? err.message : String(err),
                  },
                  'Event projection lost its database connection; retrying',
                );
              },
            });
          } catch (err) {
            const stationOcppId =
              typeof event.payload.stationId === 'string'
                ? event.payload.stationId
                : event.aggregateType === 'ChargingStation'
                  ? event.aggregateId
                  : null;
            if (await failedOnDeletedStation(err, stationOcppId)) {
              logger.debug(
                {
                  eventType,
                  aggregateId: event.aggregateId,
                  stationId,
                  errorCode: pgErrorCode(err),
                  constraint: pgConstraintName(err),
                },
                'Event projection skipped: the station no longer exists',
              );
              return;
            }
            logger.error(
              {
                eventType,
                aggregateId: event.aggregateId,
                stationId,
                attempts,
                errorCode: pgErrorCode(err),
                error: err instanceof Error ? err.message : String(err),
              },
              'Event projection failed',
            );
          }
        },
        bound,
      );
    });
  }

  // A station deleted while it is connected (an operator or a test cleanup
  // deleting the row) still has events in its projection lane: the message log
  // of its last messages, its disconnect. Their INSERTs then fail with a foreign
  // key violation. The WHERE EXISTS guards cannot prevent all of them: the guard
  // reads a snapshot that still holds the station while the DELETE runs, and the
  // foreign key check then waits for the DELETE and fails once it commits. Such
  // a failure is expected only when the station is gone; a foreign key
  // violation for a station that exists is a bug and is logged as one.
  async function failedOnDeletedStation(
    err: unknown,
    stationOcppId: string | null,
  ): Promise<boolean> {
    if (stationOcppId == null || pgErrorCode(err) !== PG_FOREIGN_KEY_VIOLATION) return false;
    try {
      const rows = await sql`SELECT 1 FROM charging_stations WHERE station_id = ${stationOcppId}`;
      if (rows.length > 0) return false;
    } catch (lookupErr) {
      logger.warn(
        { err: lookupErr, stationId: stationOcppId },
        'Station lookup after a failed projection failed',
      );
      return false;
    }
    // Later events of the station must not reuse its cached database id.
    lookups.invalidateStationCache(stationOcppId);
    return true;
  }

  // Station-watch alert: the station may now be free for a watching driver
  // (a connector became available, the station came online, reported itself
  // available, finished a firmware install, or lost a reservation). The shared
  // driver availability rule decides, and the worker claim makes repeated
  // signals one alert. Fail-open: the state that triggered it is stored.
  async function checkStationWatches(stationUuid: string): Promise<void> {
    try {
      await alertStationWatchersIfAvailable(sql, stationUuid);
    } catch (err) {
      logger.warn({ err, stationUuid }, 'Station-watch check failed');
    }
  }

  /** The active session of an EVSE, for a reading that names no transaction. */
  async function activeSessionOnEvse(evseUuid: string): Promise<string | null> {
    const [row] = await sql`
      SELECT id FROM charging_sessions WHERE evse_id = ${evseUuid} AND status = 'active'
      ORDER BY started_at DESC LIMIT 1
    `;
    return (row?.id as string | undefined) ?? null;
  }

  // The newest session of an EVSE in any status, for a reading that names no
  // transaction (1.6 without a transactionId, a standalone 2.x MeterValues).
  // One that ended over a day ago is not what the EVSE meters now.
  async function latestSessionIdOnEvse(evseUuid: string): Promise<string | null> {
    const [row] = await sql`
      SELECT id, (ended_at IS NULL OR ended_at > now() - interval '1 day') AS recent
      FROM charging_sessions WHERE evse_id = ${evseUuid}
      ORDER BY started_at DESC LIMIT 1
    `;
    return row?.recent === true ? (row.id as string) : null;
  }

  // The session a transaction-scoped meter reading belongs to, with its EVSE.
  // A transactionId is unique per station, so it decides alone and matches any status (a
  // reading can arrive after the session ended or faulted). An unknown
  // transactionId returns null so the caller buffers it until Started arrives,
  // instead of guessing another session on the station.
  async function resolveMeterValueSession(
    stationUuid: string,
    evseUuid: string | null,
    transactionId: string | undefined,
  ): Promise<{
    id: string;
    evseUuid: string | null;
    transactionId: string | null;
    active: boolean;
  } | null> {
    const rows =
      transactionId != null
        ? await sql`
            SELECT id, evse_id, transaction_id, status FROM charging_sessions
            WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
            LIMIT 1
          `
        : evseUuid != null
          ? await sql`
              SELECT id, evse_id, transaction_id, status FROM charging_sessions
              WHERE evse_id = ${evseUuid} AND status = 'active'
              ORDER BY started_at DESC
              LIMIT 1
            `
          : [];
    const row = rows[0];
    if (row == null) return null;
    return {
      id: row.id as string,
      evseUuid: (row.evse_id as string | null) ?? null,
      transactionId: (row.transaction_id as string | null) ?? transactionId ?? null,
      active: row.status === 'active',
    };
  }

  // Cached holiday loader (60s TTL)
  // ---- Payment simulation helpers (used in Started/Ended handlers) ----

  // Retried on a lost connection: the UPDATE is idempotent, and each log INSERT
  // is one statement run once per event.
  safeSubscribe(
    'station.Connected',
    async (event: DomainEvent, attempt: ProjectionAttempt) => {
      const stationUuid = await lookups.getStationUuid(event);
      if (stationUuid == null) return;

      const ocppProtocol = (event.payload as { ocppProtocol?: string }).ocppProtocol ?? null;
      const remoteAddress = (event.payload as { remoteAddress?: string }).remoteAddress ?? null;
      const endpointUrl = (event.payload as { endpointUrl?: string | null }).endpointUrl ?? null;
      const { securityProfile, clientCertificateId, directTls, serverRoot, throughController } =
        event.payload as {
          securityProfile?: number | null;
          clientCertificateId?: number | null;
          directTls?: boolean;
          serverRoot?: string | null;
          throughController?: boolean;
        };
      const viaLocalControllerId =
        (event.payload as { viaLocalControllerId?: string }).viaLocalControllerId ?? null;
      // Which certificate opened it: `revokeReplacedCertificates` reads the order of the sign-ins.
      const connectedMetadata = {
        ...(viaLocalControllerId == null ? {} : { viaLocalController: viaLocalControllerId }),
        ...(clientCertificateId == null ? {} : { clientCertificateId }),
      };
      const ageSeconds =
        event.occurredAt == null
          ? 0
          : Math.max(0, (Date.now() - new Date(event.occurredAt).getTime()) / 1000);

      await sql`
        UPDATE charging_stations
        SET is_online = true, last_heartbeat = now(), updated_at = now(),
            ocpp_protocol = COALESCE(${ocppProtocol}, ocpp_protocol),
            ocpp_endpoint_url = ${endpointUrl},
            -- When the connection was made, on the clock of the database: this may run later.
            connected_at = now() - make_interval(secs => ${ageSeconds}),
            connected_security_profile = ${securityProfile ?? null},
            connected_certificate_id = ${clientCertificateId ?? null},
            connected_tls = ${directTls === true},
            connected_server_root = ${directTls === true ? (serverRoot ?? null) : null},
            connected_through_controller = ${throughController === true}
        WHERE id = ${stationUuid}
      `;

      const connLog = await attempt.once(
        'connection-log',
        () => sql`
          INSERT INTO connection_logs (station_id, event, protocol, remote_address, metadata)
          SELECT ${stationUuid}, 'connected', ${ocppProtocol}, ${remoteAddress},
            ${Object.keys(connectedMetadata).length === 0 ? null : sql.json(connectedMetadata)}
          WHERE EXISTS (SELECT 1 FROM charging_stations WHERE id = ${stationUuid})
        `,
      );
      if (connLog.count === 0) {
        lookups.invalidateStationCache(event.aggregateId);
        return;
      }

      // Back from offline: each connector the disconnect logged as unavailable
      // returns to its stored status, the mirror of the disconnect rows. A
      // connector that is faulted stays down in the history (uptime, NEVI):
      // the station's post-boot report of an unchanged status logs nothing.
      // One statement, so a retry never logs a part twice.
      await attempt.once(
        'port-status-log',
        () => sql`
          INSERT INTO port_status_log (station_id, evse_id, connector_id, previous_status, new_status, timestamp)
          SELECT ${stationUuid}, e.evse_id, c.connector_id, 'unavailable', c.status, now()
          FROM connectors c
          INNER JOIN evses e ON c.evse_id = e.id
          WHERE e.station_id = ${stationUuid}
            AND c.status != 'unavailable'
        `,
      );

      const siteId = await lookups.resolveSiteId(stationUuid);
      await notify.notifyChange('station.status', stationUuid, siteId);
      if (siteId != null) {
        await notify.notifyOcpiPush('location', { siteId });
      }
      // Back online: the station may be free again with no connector change.
      await checkStationWatches(stationUuid);
      // A Local Controller back after its offline alert: one recovery alert.
      await localControllerOffline.controllerConnected(event, stationUuid);
      // A departure-aware site plans with the station again (never throws).
      if (siteId != null) {
        await markSitePlanStale(siteId, 'station_online', logger, { departureAwareOnly: true });
      }
    },
    { retryOnConnectionError: true },
  );

  // The station's OCPP message log lists the commands of the offline command
  // queue as Queued: refresh it when a command joins or leaves the queue.
  async function notifyMessageLogChanged(stationOcppId: string): Promise<void> {
    const stationUuid = await lookups.resolveStationUuid(stationOcppId);
    if (stationUuid == null) return;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('ocpp.message', stationUuid, siteId);
  }

  // Drains the offline command queue of a station: each command claimed before it
  // is published, so it is sent at most once.
  async function drainQueue(stationUuid: string, stationOcppId: string): Promise<void> {
    try {
      const drained = await drainOfflineCommandQueue(sql, pubsub, stationOcppId, logger);
      if (drained.superseded > 0 || drained.cancelledFirmware > 0 || drained.sent > 0) {
        await notify.notifyChange(
          'ocpp.message',
          stationUuid,
          await lookups.resolveSiteId(stationUuid),
        );
      }
    } catch (err) {
      logger.debug({ err, stationOcppId }, 'Offline command queue drain failed; continuing');
    }
  }

  // The station may now receive CSMS calls (BootNotification Accepted, or its
  // first message after a reconnect without a reboot).
  safeSubscribe('station.Ready', async (event: DomainEvent) => {
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;
    const ocppProtocol = (event.payload as { ocppProtocol?: string }).ocppProtocol ?? null;

    // After a boot, ask again for the inventory report while it is still needed.
    if ((event.payload as { afterBoot?: boolean }).afterBoot === true) {
      inventoryReports.request(stationUuid, 'boot');
    }

    const stationOcppId = event.aggregateId;
    await drainQueue(stationUuid, stationOcppId);

    // Firmware campaigns that started while the station was offline send it
    // their update now (each campaign station claimed once).
    try {
      await dispatchPendingFirmwareCampaigns(sql, pubsub, { stationUuid, stationOcppId }, logger);
    } catch (err) {
      logger.warn({ err, stationOcppId }, 'Firmware campaign dispatch on connect failed');
    }

    // The low signal monitors of the SIM settings are sent again after a boot
    // (configuration, not a read). With the alert off, only monitors marked for
    // clearing while the station was offline are cleared.
    try {
      const signal = await getSimGeneralSettings();
      await syncStationLowSignalMonitor(
        { id: stationUuid, stationId: stationOcppId, ocppProtocol, isOnline: true },
        signal,
        { pubsub, log: logger },
        { afterBoot: true },
      );
    } catch (err) {
      logger.warn({ err, stationOcppId }, 'Low signal monitor not sent after boot');
    }

    // Both versions: OCPP 1.6 stations get the Idle screen through the
    // vendor DataTransfer (station-message.service.ts). After a boot every
    // slot is sent again: the station may have lost its display messages.
    if (ocppProtocol != null) {
      try {
        await enqueueStationRefresh({
          stationOcppId,
          internalStationId: stationUuid,
          ocppProtocol,
          afterBoot: (event.payload as { afterBoot?: boolean }).afterBoot === true,
        });
      } catch (err) {
        logger.debug({ err, stationOcppId }, 'Station-message refresh not queued; continuing');
      }
    }

    // Re-assert active maintenance. A station that was offline during the
    // maintenance fan-out (or rebooted and lost state) reconnects reporting
    // Available; without this it stays operative for the rest of the window.
    // The worker runs the queued job and re-sends ChangeAvailability
    // (Inoperative) plus the maintenance display message for this station.
    // Debounced per station: a flapping connection (or a fleet-wide reconnect
    // wave) would otherwise enqueue one fan-out job per reconnect.
    try {
      const lastPublished = reassertDebounce.get(stationUuid);
      if (lastPublished == null) {
        const maintRows = await sql`
          SELECT me.id, me.site_id
          FROM maintenance_events me
          JOIN charging_stations cs ON cs.site_id = me.site_id
          WHERE cs.id = ${stationUuid}
            AND me.status = 'active'
            AND me.planned_start_at < now() AND me.planned_end_at > now()
            AND (me.affected_station_ids IS NULL
                 OR me.affected_station_ids = '{}'::text[]
                 OR ${stationUuid} = ANY(me.affected_station_ids))
          LIMIT 1
        `;
        const activeEvent = maintRows[0];
        if (activeEvent != null) {
          reassertDebounce.set(stationUuid);
          await enqueueMaintenanceFanout({
            eventId: activeEvent.id as string,
            siteId: activeEvent.site_id as string,
            phase: 'reassert',
            stationDbIds: [stationUuid],
            nonce: Date.now().toString(36),
          });
        }
      }
    } catch (err) {
      logger.warn({ err, stationOcppId }, 'Maintenance re-assert not queued; continuing');
    }
  });

  // A station of a Free Vend site that connects without a boot, or whose boot
  // was accepted, gets the site's template when it still needs it
  // (free-vend-push.ts). Its own subscriptions after the queue drain above, so a
  // restore template held in the queue goes out before it. Not awaited: the
  // answer of the station must not hold its projection lane.
  const giveFreeVendTemplate = async (event: DomainEvent, booted: boolean): Promise<void> => {
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;
    const at = event.occurredAt ?? new Date();
    const connectedAt = getString(event.payload, 'connectedAt');
    const moment = {
      connectedAt: connectedAt != null ? new Date(connectedAt) : at,
      bootAt: booted ? at : null,
    };
    void pushFreeVendOnReady(stationUuid, moment, pubsub).catch((err: unknown) => {
      // fail-open: drivers still charge free with any card; the next connection tries again.
      logger.warn(
        { err, stationId: event.aggregateId },
        'Free Vend template not sent after the station connected',
      );
    });
  };
  safeSubscribe('station.Ready', async (event: DomainEvent) => {
    // An accepted boot comes as station.BootAccepted.
    if ((event.payload as { afterBoot?: boolean }).afterBoot === true) return;
    await giveFreeVendTemplate(event, false);
  });
  safeSubscribe('station.BootAccepted', async (event: DomainEvent) => {
    // What a station that had not booted yet refused is due now (command.Queued).
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid != null) await drainQueue(stationUuid, event.aggregateId);
    await giveFreeVendTemplate(event, true);
  });

  // Retried on a lost connection: the UPDATE is idempotent, each log INSERT is
  // one statement run once per event, and the reservation notifications are
  // the last step and never throw.
  safeSubscribe(
    'station.Disconnected',
    async (event: DomainEvent, attempt: ProjectionAttempt) => {
      const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
      if (stationUuid == null) return;

      // A station that already reconnected to another OCPP instance (rolling
      // deploy, load balancer) is still online: only the old connection closed.
      if (registry != null && instanceId != null) {
        try {
          const owner = await registry.getInstanceId(event.aggregateId);
          if (owner != null && owner !== instanceId) {
            logger.info(
              { stationId: event.aggregateId, instanceId, owner },
              'Station is connected to another OCPP instance; not marking it offline',
            );
            return;
          }
        } catch (err) {
          logger.warn(
            { err, stationId: event.aggregateId },
            'Connection registry lookup failed on disconnect; marking the station offline',
          );
        }
      }

      await sql`
      UPDATE charging_stations
      SET is_online = false, updated_at = now(),
          disconnected_at = CASE WHEN is_online THEN now() ELSE disconnected_at END
      WHERE id = ${stationUuid}
    `;

      const { remoteAddress = null, reason = null } = event.payload as {
        remoteAddress?: string;
        reason?: string;
      };
      // A socket this instance closed while stopping (rolling deploy): the station
      // is offline until it reconnects to another instance, but it did not fail.
      const serverShutdown = reason === SERVER_SHUTDOWN_DISCONNECT_REASON;
      const connLog = await attempt.once(
        'connection-log',
        () => sql`
      INSERT INTO connection_logs (station_id, event, remote_address, metadata)
      SELECT ${stationUuid}, 'disconnected', ${remoteAddress},
        ${serverShutdown ? sql.json({ reason }) : null}
      WHERE EXISTS (SELECT 1 FROM charging_stations WHERE id = ${stationUuid})
    `,
      );
      if (connLog.count === 0) {
        lookups.invalidateStationCache(event.aggregateId);
        return;
      }

      // Batch the port_status_log inserts for all connectors transitioning to
      // unavailable. A multi-connector station previously triggered N serial
      // inserts per disconnect; one INSERT ... SELECT covers them all. The
      // WHERE filter also skips connectors that were already unavailable so
      // we do not emit no-op transitions (mirrors the dedup logic in the
      // StatusNotification path).
      await attempt.once(
        'port-status-log',
        () => sql`
      INSERT INTO port_status_log (station_id, evse_id, connector_id, previous_status, new_status, timestamp)
      SELECT ${stationUuid}, e.evse_id, c.connector_id, c.status, 'unavailable', now()
      FROM connectors c
      INNER JOIN evses e ON c.evse_id = e.id
      WHERE e.station_id = ${stationUuid}
        AND c.status != 'unavailable'
    `,
      );

      const siteId = await lookups.resolveSiteId(stationUuid);
      await notify.notifyChange('station.status', stationUuid, siteId);
      if (siteId != null) {
        await notify.notifyOcpiPush('location', { siteId });
      }

      // Holds of a station that went offline (G16): active holds are cancelled
      // as system without a fee and drivers on an in_use hold are told. Not on
      // a server shutdown: the station did not fail and reconnects within
      // seconds, so every deploy would cancel holds.
      if (serverShutdown) return;
      // A Local Controller's own connection: one grouped alert for it and its members.
      await localControllerOffline.controllerDisconnected(event, stationUuid);
      // A departure-aware site plans without the station's power (never throws).
      if (siteId != null) {
        await markSitePlanStale(siteId, 'station_offline', logger, { departureAwareOnly: true });
      }
      await projectStationOutageHolds(deps, {
        stationUuid,
        stationOcppId: event.aggregateId,
        cause: 'offline',
      });
    },
    { retryOnConnectionError: true },
  );

  // A firmware change voids the limit method a Charging Limit Check confirmed (fail-open).
  const markLimitChecksOutOfDate = async (stationUuid: string): Promise<void> => {
    try {
      await markStationLimitChecksOutOfDate(sql, stationUuid);
    } catch (err: unknown) {
      logger.warn({ err, stationUuid }, 'Marking the Charging Limit Check out of date failed');
    }
  };

  safeSubscribe('ocpp.BootNotification', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const firmwareVersion = getString(payload, 'firmwareVersion');
    // A boot without a model or serial number keeps the stored one (an
    // operator may have typed it from the label); a reported one is stamped.
    const model = getString(payload, 'model')?.trim() || null;
    const serialNumber = getString(payload, 'serialNumber')?.trim() || null;
    // An empty ICCID or IMSI is none: it neither replaces the stored one nor closes the SIM attachment.
    const iccid = getString(payload, 'iccid')?.trim() || null;
    const imsi = getString(payload, 'imsi')?.trim() || null;
    const vendorName = getString(payload, 'vendorName');

    // When it started, on the clock of the database: what it listed before says nothing any more
    // (services root-state.ts).
    const bootAge =
      event.occurredAt == null
        ? 0
        : Math.max(0, (Date.now() - new Date(event.occurredAt).getTime()) / 1000);
    if (getString(payload, 'reason') !== 'Triggered') {
      await noteStationStart(sql, stationUuid, bootAge);
    }

    // Check if station is pending onboarding
    const [current] = await sql`
      SELECT onboarding_status, iccid, firmware_version FROM charging_stations WHERE id = ${stationUuid}
    `;

    // Persist the booted vendor string in metadata.bootVendor for diagnostic
    // visibility. The authoritative vendor is `vendor_id` (operator-managed
    // FK to the vendors table); a free-text column would create a divergent
    // second source of truth. Stashing in metadata preserves the
    // self-reported value for "did this station ship under a different
    // vendor than expected" investigations without schema churn.
    if (current?.onboarding_status === 'accepted') {
      await sql`
        UPDATE charging_stations
        SET
          firmware_version = ${firmwareVersion},
          model = COALESCE(${model}, model),
          serial_number = COALESCE(${serialNumber}, serial_number),
          model_reported_at = CASE WHEN ${model}::text IS NULL THEN model_reported_at ELSE now() END,
          serial_number_reported_at = CASE
            WHEN ${serialNumber}::text IS NULL THEN serial_number_reported_at ELSE now()
          END,
          iccid = COALESCE(${iccid}, iccid),
          iccid_source = CASE WHEN ${iccid}::text IS NULL THEN iccid_source ELSE 'reported' END,
          iccid_entered_by = CASE WHEN ${iccid}::text IS NULL THEN iccid_entered_by END,
          iccid_entered_with_all_sites = ${iccid}::text IS NULL AND iccid_entered_with_all_sites,
          imsi = COALESCE(${imsi}, imsi),
          metadata = CASE
            WHEN ${vendorName}::text IS NULL THEN metadata
            ELSE COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('bootVendor', ${vendorName}::text)
          END,
          is_online = true,
          updated_at = now()
        WHERE id = ${stationUuid}
      `;
      if (firmwareVersion != null && current.firmware_version !== firmwareVersion) {
        await markLimitChecksOutOfDate(stationUuid);
      }
      // A reboot starts a new status ordering epoch: the station's clock may
      // have moved back, and its post-boot reports carry the current state.
      await startStatusOrderingEpoch(sql, stationUuid);
      // The station may have lost its transactions in the reboot: an Available
      // report of a session's connector after it starts the wait to end it.
      try {
        await markSessionsForBootCheck(sql, stationUuid, event.occurredAt);
      } catch (err: unknown) {
        logger.warn(
          { err, stationId: event.aggregateId },
          'Boot check of active sessions not recorded; stale session cleanup ends a lost one',
        );
      }
      // Availability comes from its inputs, so a disable or fault survives the
      // reboot. A reboot ends a firmware install, so one still marked
      // installing is cleared; a failed install stays until the operator enables.
      const bootChange = await clearStationFirmwareInstalling(sql, stationUuid);
      // A reboot that ends an install frees the station with no connector change.
      if (bootChange.availabilityChanged) await checkStationWatches(stationUuid);
    } else {
      // Pending or blocked: update hardware info and online status but do not touch availability
      await sql`
        UPDATE charging_stations
        SET
          firmware_version = ${firmwareVersion},
          model = COALESCE(${model}, model),
          serial_number = COALESCE(${serialNumber}, serial_number),
          model_reported_at = CASE WHEN ${model}::text IS NULL THEN model_reported_at ELSE now() END,
          serial_number_reported_at = CASE
            WHEN ${serialNumber}::text IS NULL THEN serial_number_reported_at ELSE now()
          END,
          iccid = COALESCE(${iccid}, iccid),
          iccid_source = CASE WHEN ${iccid}::text IS NULL THEN iccid_source ELSE 'reported' END,
          iccid_entered_by = CASE WHEN ${iccid}::text IS NULL THEN iccid_entered_by END,
          iccid_entered_with_all_sites = ${iccid}::text IS NULL AND iccid_entered_with_all_sites,
          imsi = COALESCE(${imsi}, imsi),
          metadata = CASE
            WHEN ${vendorName}::text IS NULL THEN metadata
            ELSE COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('bootVendor', ${vendorName}::text)
          END,
          is_online = true,
          updated_at = now()
        WHERE id = ${stationUuid}
      `;
    }

    if (firmwareVersion != null && current?.firmware_version !== firmwareVersion) {
      // Another firmware may support what the last one did not: it is asked again.
      await sql`
        UPDATE charging_stations
        SET certificate_support = 'unknown', certificate_support_reason = NULL,
            certificate_support_checked_at = NULL
        WHERE id = ${stationUuid} AND certificate_support <> 'unknown'
      `;
    }

    // The ICCID is stored as reported, so a person's earlier entry no longer
    // names its origin. A SIM attachment is for the SIM the station held,
    // so another SIM (a trailing F does not count) closes it. This close runs
    // also while the SIM switches are off, the one exception to "no change
    // while off": it creates no SIM data and calls no provider, it only keeps
    // the stored attachments true to the station. While a provider switch is
    // on the reported SIM is then attached as on a Refresh (E10): reported,
    // unconfirmed, never displacing; no provider call.
    if (iccid != null && iccidChanged(current?.iccid as string | null | undefined, iccid)) {
      let closed = true;
      try {
        await closeStationAttachmentOnIccidChange(stationUuid, iccid, logger);
      } catch (err: unknown) {
        closed = false;
        logger.error(
          { err, stationId: event.aggregateId },
          'SIM attachment not closed after an ICCID change; detach it on the SIM page',
        );
      }
      if (closed && (await isSimProviderSwitchOn())) {
        try {
          await attachStationSimOnBoot(stationUuid, imsi, logger);
        } catch (err: unknown) {
          logger.error(
            { err, stationId: event.aggregateId },
            'Reported SIM not attached after an ICCID change; a Refresh attaches it',
          );
        }
      }
    }

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.status', stationUuid, siteId);

    // Refresh display-message slots before the config push: the push block
    // below early-returns when debounced and must stay the LAST block in this
    // handler. A boot render sends every slot again (the station may have lost
    // its display messages); it shares its job with the station.Ready one.
    try {
      const [msgStationRow] = await sql`
        SELECT ocpp_protocol FROM charging_stations WHERE id = ${stationUuid}
      `;
      const msgProtocol = msgStationRow?.ocpp_protocol as string | null;
      if (msgProtocol != null) {
        await enqueueStationRefresh({
          stationOcppId: event.aggregateId,
          internalStationId: stationUuid,
          ocppProtocol: msgProtocol,
          afterBoot: true,
        });
      }
    } catch (err) {
      logger.debug({ err }, 'Station-message refresh not queued; continuing');
    }

    // Push OCPP configuration to station after boot
    try {
      if (bootConfigRecentlyPushed(event.aggregateId)) {
        logger.debug({ stationId: event.aggregateId }, 'Boot config push skipped: pushed recently');
        return;
      }
      markBootConfigPushed(event.aggregateId);
      const stationOcppId = event.aggregateId;

      // The station's data plan and charging kind (AC or DC from its
      // connector types) pick the values; the protocol picks the commands.
      const planState = (await readStationDataPlans([stationUuid])).get(stationUuid);
      const plan = planState?.plan ?? DEFAULT_DATA_PLAN;
      const chargingKind = planState?.chargingKind ?? 'ac';
      const protocol = planState?.ocppProtocol ?? null;
      const values = await getDataPlanValues(plan);

      const publishCmd = (action: string, payload: Record<string, unknown>, version: string) =>
        publishOcppCommand(pubsub, { stationId: stationOcppId, action, payload, version });

      // The heartbeat goes in the BootNotification reply. An idle interval of
      // 0 is sent (no idle readings); 2.x lists hold only the measurands of
      // the station's protocol.
      if (protocol != null) {
        for (const cmd of buildDataPlanCommands(protocol, values, chargingKind, {
          includeHeartbeat: false,
          metering: planState?.isLocalController !== true,
        })) {
          await publishCmd(cmd.action, cmd.payload, protocol);
        }
      }

      logger.info(
        {
          stationId: stationOcppId,
          protocol,
          dataPlan: plan,
          chargingKind,
          meterValueInterval: values[chargingKind].meterValueInterval,
          clockAlignedInterval: values.clockAlignedInterval,
        },
        'Pushed OCPP configuration on boot',
      );
    } catch (err) {
      logger.warn(
        { stationId: event.aggregateId, error: err instanceof Error ? err.message : String(err) },
        'Failed to push OCPP configuration on boot',
      );
    }
  });

  // A rebooted station may have lost its load management limit: the next
  // load management cycle sends it again instead of waiting for the refresh
  // interval. Its own subscription, so the boot handler above keeps its
  // config push last; one statement keyed by the OCPP identity.
  safeSubscribe('ocpp.BootNotification', async (event: DomainEvent) => {
    let resends = false;
    try {
      // The records go unknown first, in one statement with applied_at: a cycle
      // never reads applied_at null beside the records of before the boot.
      const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
      if (stationUuid != null) {
        // It may have lost its limits: unknown, reserved at what it may draw until it accepts one.
        // A changed record nulled applied_at too.
        resends = await siteRows.applyLimitEvent(stationUuid, { type: 'boot' });
      }
    } catch (err) {
      // fail-open: the resend asked for below gives the station its limits again.
      logger.warn(
        { err, stationId: event.aggregateId },
        'Recording a boot on the load management limits failed',
      );
    }
    // Also when the boot could not be recorded: the station may hold no limit now.
    if (!resends) await markLimitsForResend(event.aggregateId, 'boot');
    recomputeLoadManagement(event.aggregateId, 'station_boot');
  });

  // The proof that the station has not taken a password whose answer was lost.
  safeSubscribe('ocpp.BootNotification', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;
    await noteStationRestart(sql, stationUuid, getString(event.payload, 'reason') ?? null);
  });

  // A Local Controller's own boot: read its variables and send its member
  // list (plan 8.1, 8.2). Not awaited: the controller answers after it got its
  // BootNotification reply, and the commands wait up to their timeout.
  safeSubscribe('ocpp.BootNotification', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;
    const [row] = await sql`SELECT kind, site_id FROM charging_stations WHERE id = ${stationUuid}`;
    if (row?.['kind'] !== 'local_controller') return;
    void syncLocalControllerAfterBoot(
      sql,
      (stationOcppId, action, payload) =>
        sendOcppCommandAndWait(stationOcppId, action, payload, undefined, {
          pubsub,
          noQueue: true,
        }),
      stationUuid,
      event.aggregateId,
      logger,
    )
      // Its report and member list are stored after the status event of the boot:
      // an open controller page reads them now.
      .then(() =>
        notify.notifyChange('station.status', stationUuid, row['site_id'] as string | null),
      )
      .catch((err: unknown) => {
        logger.warn(
          { err, stationId: event.aggregateId },
          'Local Controller sync after boot failed',
        );
      });
  });

  // Retried on a lost connection: the UPDATE and the registry refresh are idempotent.
  safeSubscribe(
    'ocpp.Heartbeat',
    async (event: DomainEvent) => {
      const stationUuid = await lookups.getStationUuid(event);
      if (stationUuid == null) return;

      await sql`
        UPDATE charging_stations
        -- Not updated_at: a heartbeat changes nothing a partner sees, and it is
        -- part of the last_updated of the published OCPI location.
        SET last_heartbeat = now()
        WHERE id = ${stationUuid}
      `;

      // Refresh registry TTL on heartbeat for horizontal scaling
      if (registry != null && instanceId != null) {
        try {
          await registry.register(event.aggregateId, instanceId);
        } catch (err) {
          logger.debug(
            { err, instanceId, aggregateId: event.aggregateId },
            'Registry refresh failed on heartbeat; continuing',
          );
        }
      }
    },
    { retryOnConnectionError: true },
  );

  // Retried on a lost connection. The status write is guarded by the report
  // timestamp (an equal timestamp applies again with the same result), and its
  // first result is kept so the follow-ups see the real previous status. The
  // command publishes run once; the 1.6 idle statements are guarded (the idle
  // notification is claimed in its UPDATE); the station-watch check is last
  // and never throws.
  safeSubscribe(
    'ocpp.StatusNotification',
    async (event: DomainEvent, attempt: ProjectionAttempt) => {
      const payload = event.payload;
      const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
      if (stationUuid == null) return;

      const evseIdNum = payload.evseId as number;
      const connectorIdNum = payload.connectorId as number;
      const ocppStatus = payload.connectorStatus as string;
      const dbStatus = statusOfOcpp(ocppStatus);
      // The station's own timestamp orders status reports; null when a 1.6
      // station sent none (see statusReportedAt in station-status.ts).
      const reportedTimestamp = typeof payload.timestamp === 'string' ? payload.timestamp : null;

      // EVSE 0 is the station itself (OCPP 1.6 connector 0, OCPP 2.x evseId 0 or
      // NotifyEvent ChargingStation), never a plug: record it on the station
      // instead of creating an EVSE 0 / connector 0 row.
      if (evseIdNum === 0) {
        const reported =
          dbStatus === 'faulted'
            ? 'faulted'
            : dbStatus === 'unavailable'
              ? 'unavailable'
              : 'available';
        const stationChange = await attempt.memo('station-status', () =>
          setStationReportedStatus(sql, stationUuid, reported, reportedTimestamp),
        );
        if (!stationChange.applied) {
          logger.info(
            { stationId: event.aggregateId, status: ocppStatus, timestamp: reportedTimestamp },
            'Ignored a station status older than the stored one',
          );
          return;
        }
        const stationSiteId = await lookups.resolveSiteId(stationUuid);
        await notify.notifyChange('station.status', stationUuid, stationSiteId);
        if (stationSiteId != null) {
          await notify.notifyOcpiPush('location', { siteId: stationSiteId });
        }
        if (reported === 'available') await checkStationWatches(stationUuid);
        // A faulted station ends its active holds (G16), guarded per hold.
        if (reported === 'faulted') {
          await projectStationOutageHolds(deps, {
            stationUuid,
            stationOcppId: event.aggregateId,
            cause: 'faulted',
          });
        }
        return;
      }

      const applied = await attempt.memo('connector-status', () =>
        applyConnectorStatus(sql, {
          stationUuid,
          evseId: evseIdNum,
          connectorId: connectorIdNum,
          status: dbStatus,
          timestamp: reportedTimestamp,
        }),
      );
      if (!applied.stationExists) {
        lookups.invalidateStationCache(event.aggregateId);
        return;
      }
      // An older report than the stored one (offline replay, another projection
      // lane or pod) changed nothing, so none of the follow-ups below apply.
      if (!applied.applied) {
        logger.info(
          {
            stationId: event.aggregateId,
            evseId: evseIdNum,
            connectorId: connectorIdNum,
            status: ocppStatus,
            timestamp: reportedTimestamp,
          },
          'Ignored a connector status older than the stored one',
        );
        return;
      }
      const resolvedEvseUuid = applied.evseUuid;
      const previousDbStatus = applied.previousStatus;
      const didAutoCreateConnector = applied.autoCreated;

      const siteId = await lookups.resolveSiteId(stationUuid);
      await notify.notifyChange('station.status', stationUuid, siteId);
      if (siteId != null) {
        await notify.notifyOcpiPush('location', { siteId });
      }

      // A connector learned by auto-discovery has no type or rated power yet:
      // ask the station for its FullInventory report (inventory-report.ts).
      if (didAutoCreateConnector) {
        await attempt.once('inventory-report', () => {
          inventoryReports.request(stationUuid, 'discovered');
          return Promise.resolve();
        });
      }

      // Trigger station-message refresh on real connector-status transitions for
      // OCPP 2.1 stations. The shared push helper re-evaluates the current
      // connector status and rewrites slot 9000 (Available/Occupied/Reserved
      // share Idle) plus the persistent Faulted (9004) and Unavailable (9005)
      // slots; transaction-state slots (9001-9003) are handled by the
      // TransactionEvent projection. Gate on (a) status actually changed -- real
      // stations sometimes resend the same status on heartbeat ticks -- and
      // (b) the transition is one that can change what the station displays.
      const STATION_MESSAGE_RELEVANT_STATUSES = new Set([
        'Available',
        'Occupied',
        'Reserved',
        'Faulted',
        'Unavailable',
        'Preparing',
        'EVConnected',
        'Finishing',
      ]);
      if (dbStatus !== previousDbStatus && STATION_MESSAGE_RELEVANT_STATUSES.has(ocppStatus)) {
        await attempt.once('station-message-refresh', async () => {
          try {
            const [stationRow] = await sql`
          SELECT ocpp_protocol FROM charging_stations WHERE id = ${stationUuid}
        `;
            const protocol = stationRow?.ocpp_protocol as string | null | undefined;
            if (protocol != null) {
              await enqueueStationRefresh({
                stationOcppId: event.aggregateId,
                internalStationId: stationUuid,
                ocppProtocol: protocol,
              });
            }
          } catch (err) {
            logger.debug(
              { err, stationId: event.aggregateId },
              'Station-message refresh not queued; continuing',
            );
          }
        });
      }

      // After a boot, Available of a session's own connector with no word of
      // the transaction since starts the wait the session end sweep ends it
      // after; a 1.6 running status says the transaction goes on.
      const bootCheckTarget = {
        stationUuid,
        evseUuid: resolvedEvseUuid,
        connectorId: connectorIdNum,
      };
      if (dbStatus === 'available') {
        const waiting = await attempt.memo('boot-lost-wait', () =>
          startBootLostWait(sql, bootCheckTarget),
        );
        for (const sessionId of waiting) {
          logger.info(
            { sessionId, stationId: event.aggregateId, connectorId: connectorIdNum },
            'Connector available after a boot without the transaction; ending the session after the wait',
          );
        }
      } else if (isStatusIn(BOOT_TRANSACTION_RUNNING_STATUSES, dbStatus)) {
        await attempt.memo('boot-check-clear', () => clearBootCheck(sql, bootCheckTarget));
      }

      // StatusNotification idle detection. Idle fees accrue only while the EV
      // suspends: OCPP 1.6 SuspendedEV opens a period on the active session of
      // this EVSE. Every other status that says the EV is not the one pausing
      // closes an open period at the status timestamp: Charging, Preparing,
      // a station-side SuspendedEVSE, Finishing, Faulted (1.6 and 2.1),
      // Unavailable, Available, Reserved. OCPP 2.1 Occupied says nothing about
      // the charging state (the TransactionEvent chargingState decides there).
      const [activeSession] = await sql`
        SELECT id, transaction_id, (idle_started_at IS NOT NULL
          AND idle_notified_at IS DISTINCT FROM idle_started_at) AS idle_notice_open
        FROM charging_sessions
        WHERE station_id = ${stationUuid} AND status = 'active' AND evse_id = ${resolvedEvseUuid}
        ORDER BY started_at DESC LIMIT 1
      `;
      // The status time on the clock of the session it belongs to.
      const statusTimestamp =
        reportedTimestamp != null && activeSession != null
          ? judgedText(
              await judgeSessionTime(
                sql,
                activeSession.id as string,
                new Date(reportedTimestamp),
                arrivalOfEvent(payload.arrival, event.occurredAt),
              ),
              reportedTimestamp,
            )
          : (reportedTimestamp ?? new Date().toISOString());
      // An idle period of the EVSE's active session open for
      // IDLE_NOTICE_MIN_SECONDS at this status notifies first, before this
      // status can end it (JB-2).
      if (activeSession?.idle_notice_open === true) {
        await notify.dispatchDueIdlingNotification(
          activeSession.id as string,
          event.aggregateId,
          activeSession.transaction_id as string,
          statusTimestamp,
        );
      }
      if (ocppStatus === 'SuspendedEV') {
        await sql`
        UPDATE charging_sessions
        SET idle_started_at = ${statusTimestamp}, updated_at = now()
        WHERE station_id = ${stationUuid} AND status = 'active' AND idle_started_at IS NULL
          AND evse_id = ${resolvedEvseUuid}
      `;
      } else if (ocppStatus !== 'Occupied') {
        await sql`
        UPDATE charging_sessions
        SET idle_minutes = idle_minutes + GREATEST(0, EXTRACT(EPOCH FROM (${statusTimestamp}::timestamptz - idle_started_at)) / 60),
            idle_started_at = NULL,
            updated_at = now()
        WHERE station_id = ${stationUuid} AND status = 'active' AND idle_started_at IS NOT NULL
          AND evse_id = ${resolvedEvseUuid}
      `;
      }

      // A connector that faulted ends the active holds of its EVSE (G16): a
      // system cancel without a fee, and the driver is told. Guarded, so a
      // retried projection cancels nothing twice.
      if (dbStatus === 'faulted' && previousDbStatus !== 'faulted') {
        await projectStationOutageHolds(deps, {
          stationUuid,
          stationOcppId: event.aggregateId,
          cause: 'faulted',
          evseUuid: resolvedEvseUuid,
        });
      }

      // Station-watch alert: a connector just became available. Only on this
      // rare available-edge (never on every StatusNotification). Kept last in
      // the handler so its query never reorders the writes above.
      if (dbStatus === 'available' && previousDbStatus !== 'available') {
        await checkStationWatches(stationUuid);
      }
    },
    { retryOnConnectionError: true },
  );

  // Retried on a lost connection: every step that must not repeat is in
  // attempt.once or attempt.memo (`started:`, `updated:`, `ended:` keys, see
  // transaction-projector.ts).
  safeSubscribe('ocpp.TransactionEvent', (e, attempt) => projector.project(e, attempt), {
    retryOnConnectionError: true,
  });

  // Steps a rerun must not repeat are keyed by reading (`mv:<i>:`): the
  // previous energy read keeps its first result (the energy UPDATE after it
  // would make a rerun see a flat reading), each idle open or close runs once
  // per reading (a rerun of an earlier reading's open would reopen a period a
  // later reading closed), and the active sessions keep their first read (a
  // rerun would see the cost the first run stored as the previous cost).
  safeSubscribe('ocpp.MeterValues', projectMeterValues, { retryOnConnectionError: true });

  interface StorableSample {
    timestamp: string;
    measurand: string;
    value: number;
    unit: string | null;
    phase: string | null;
    location: string | null;
    context: string | null;
    signed_data: unknown;
  }

  /** The samples of one MeterValue with a number, as meter_values stores them. */
  function storableSamples(mv: Record<string, unknown>, stationId: string): StorableSample[] {
    const samples: StorableSample[] = [];
    const sampledValues = (mv.sampledValue ?? []) as Array<Record<string, unknown>>;
    for (const sv of sampledValues) {
      const measurand = getString(sv, 'measurand') ?? DEFAULT_MEASURAND;
      // 2.1: sv.unitOfMeasure.unit, 1.6: sv.unit
      const unitOfMeasure = sv.unitOfMeasure as Record<string, unknown> | undefined;
      const unit = unitOfMeasure != null ? getString(unitOfMeasure, 'unit') : getString(sv, 'unit');
      // 2.1 only. Stored values carry the multiplier applied, so every reader of
      // meter_values sees the value in `unit` without knowing the multiplier.
      const multiplier =
        typeof unitOfMeasure?.multiplier === 'number' ? unitOfMeasure.multiplier : 0;
      const value = applyMultiplier(sampledNumber(sv.value), multiplier);
      // A value that is no number (finding F6): the column would take NaN,
      // and every sum over it would be NaN. The message log keeps it.
      if (!Number.isFinite(value)) {
        logger.warn(
          { stationId, measurand, unit, value: sv.value },
          'Meter value is not a number; not stored',
        );
        continue;
      }
      samples.push({
        timestamp: mv.timestamp as string,
        measurand,
        value,
        unit,
        phase: getString(sv, 'phase'),
        location: getString(sv, 'location'),
        context: getString(sv, 'context'),
        signed_data: sv.signedMeterValue ?? null,
      });
    }
    return samples;
  }

  /** What meter_values holds once per station, session and EVSE. */
  function sampleKey(sample: Record<string, unknown>): string {
    const { timestamp, measurand, phase, location } = sample;
    const ms = new Date(timestamp as string | Date).getTime();
    return JSON.stringify([ms, measurand, phase, location]);
  }

  /** Stores samples; the keys of those not stored before. Nothing for a deleted station. */
  async function storeMeterValues(
    stationUuid: string,
    target: { evseUuid: string | null; sessionId: string | null; source: string | null },
    samples: readonly StorableSample[],
  ): Promise<string[]> {
    if (samples.length === 0) return [];
    const inserted = await sql`
      INSERT INTO meter_values (
        station_id, evse_id, session_id, timestamp, measurand, value, unit,
        phase, location, context, signed_data, source
      )
      SELECT st.id, (SELECT id FROM evses WHERE id = ${target.evseUuid}), ${target.sessionId},
             s.timestamp, s.measurand, s.value, s.unit, s.phase, s.location, s.context,
             NULLIF(s.signed_data, 'null'::jsonb), ${target.source}
      FROM charging_stations st
      CROSS JOIN jsonb_to_recordset(${sql.json(asJson(samples))}) AS s(
        timestamp timestamptz, measurand text, value numeric, unit text,
        phase text, location text, context text, signed_data jsonb
      )
      WHERE st.id = ${stationUuid}
      ON CONFLICT DO NOTHING
      RETURNING timestamp, measurand, phase, location
    `;
    return inserted.map(sampleKey);
  }

  /**
   * The keys of samples that are stored with another value. A repeated message brings
   * the same values. Another value at a known time is a new reading from a clock that
   * was set back: it is not stored, but judged.
   */
  async function changedSamples(
    stationUuid: string,
    sessionId: string,
    samples: readonly StorableSample[],
  ): Promise<string[]> {
    if (samples.length === 0) return [];
    const stored = await sql`
      SELECT timestamp, measurand, phase, location, value, unit FROM meter_values
      WHERE station_id = ${stationUuid} AND session_id = ${sessionId}
        AND timestamp = ANY(${samples.map((s) => s.timestamp)}::timestamptz[])
    `;
    const known = new Map(stored.map((row) => [sampleKey(row), row]));
    return samples
      .filter((sample) => {
        const row = known.get(sampleKey({ ...sample }));
        return row != null && (Number(row.value) !== sample.value || row.unit !== sample.unit);
      })
      .map((sample) => sampleKey({ ...sample }));
  }

  async function projectMeterValues(event: DomainEvent, attempt: ProjectionAttempt): Promise<void> {
    const payload = event.payload;
    const stationId = payload.stationId as string;
    let stationUuid = await lookups.resolveStationUuid(stationId);
    if (stationUuid == null) return;

    const ocppEvseId =
      typeof payload.evseId === 'number'
        ? payload.evseId
        : typeof payload.evseId === 'string'
          ? parseInt(payload.evseId, 10)
          : 0;
    const transactionId = payload.transactionId as string | undefined;
    const source = (payload.source as string | undefined) ?? null;
    // The readings of an Ended, projected as part of it: nothing about a session
    // that goes on (running cost, limits, a repeated stop) follows from them.
    const ending = payload.ending === true;
    const arrival = arrivalOfEvent(payload.arrival, event.occurredAt);
    // The chargingState of the 2.1 TransactionEvent that carried these
    // readings. A station that reports chargingState decides the idle state
    // itself (finding JB-1): the meter fallbacks below apply only to
    // sessions whose events never carried one (1.6, and 2.1 stations
    // without chargingState).
    const eventChargingState =
      typeof payload.chargingState === 'string' ? payload.chargingState : null;

    const reportedEvseUuid = await lookups.resolveEvseUuid(stationUuid, ocppEvseId);
    // Link meter values to a session when they came from a TransactionEvent or
    // when the MeterValues message includes a transactionId (OCPP 1.6 always does this).
    const isTransactionScoped = source === 'TransactionEvent' || transactionId != null;
    const session = isTransactionScoped
      ? await resolveMeterValueSession(stationUuid, reportedEvseUuid, transactionId)
      : null;
    const sessionId = session?.id ?? null;

    // Readings of a new charge under the id of an ended session belong to no session, and must
    // not reach another one of the EVSE either. Late ones from before the end go on.
    if (session?.active === false && transactionId != null && !ending) {
      const at =
        getString(payload, 'messageAt') ??
        newestTimestamp((payload.meterValues ?? []) as { timestamp: string }[]) ??
        null;
      const seqNo = typeof payload.seqNo === 'number' ? payload.seqNo : null;
      if ((await reusedTransaction(sql, { stationUuid, transactionId, at, seqNo })) != null) return;
    }

    if (sessionId == null && transactionId != null && isTransactionScoped) {
      // An Ended without its session waits there itself.
      if (!ending) state.txBuffer.add(stationId, transactionId, event);
      return;
    }

    // A 2.1 station names the EVSE only in the first TransactionEvent, so take it
    // from the session.
    const evseUuid = session?.evseUuid ?? reportedEvseUuid;
    // Session updates below target the matched session only, so a late reading
    // for an ended session never lands on a newer session on the same EVSE.
    // Without a match, a reading on a known EVSE updates that EVSE's active
    // session. A station-wide reading (EVSE 0, 1.6 connector 0, or a 2.1
    // event without an EVSE) belongs to no session and is only stored.
    const appliesToSession = sessionId != null || evseUuid != null;

    const meterValues = payload.meterValues as Array<Record<string, unknown>> | undefined;
    if (meterValues == null) return;
    // The time of the message: its readings are judged at their distance to it.
    const messageAt =
      typeof payload.messageAt === 'string'
        ? payload.messageAt
        : (newestTimestamp(meterValues as { timestamp: string }[]) ?? '');

    // Readings whose session effects ran in this delivery (see below).
    let projectedReadings = 0;
    // The newest timestamp among the readings projected in this delivery:
    // the time a split billing segment switch applies at (finding B5).
    let latestReadingMs: number | null = null;
    // The session energy at that newest reading, when it was the session's
    // newest projected register reading (not stale): a reading at or before
    // a switch the boundary job made moves the boundary energy up to it.
    let latestReadingEnergy: { sessionId: string; energyWh: number } | null = null;
    // The newest reading names the time of the one before and brings more energy: the clock
    // of the station stands still, its time says nothing.
    let clockStands = false;
    // The meter summary of the readings projected in this delivery.
    let summaryPeakW: number | null = null;
    let summarySoc: number | null = null;
    let summarySocAtMs: number | null = null;
    // The per-phase currents of the newest reading of this delivery.
    let phaseReadings: { phase: string; amps: number }[] = [];
    let phaseReadingsAtMs: number | null = null;

    // Every sample of the message, stored in one statement: the end of a session can
    // list hundreds. Memoized: a projection retry keeps the first run's answer,
    // although that run's rows now conflict.
    const samples = meterValues.map((mv) => storableSamples(mv, stationId));
    const rows = samples.flat();
    const known = stationUuid;
    const stored = await attempt.memo('mv:stored', async () => {
      const first = await storeMeterValues(known, { evseUuid, sessionId, source }, rows);
      if (first.length > 0 || rows.length === 0) return { stationUuid: known, keys: first };
      lookups.invalidateStationCache(stationId);
      const resolved = await lookups.resolveStationUuid(stationId);
      if (resolved == null) return null;
      const target = { evseUuid, sessionId, source };
      return { stationUuid: resolved, keys: await storeMeterValues(resolved, target, rows) };
    });
    if (stored == null) return;
    stationUuid = stored.stationUuid;
    const newKeys = new Set(stored.keys);
    const repeated = rows.filter((sample) => !newKeys.has(sampleKey({ ...sample })));
    if (sessionId != null && repeated.length > 0) {
      const changed = await attempt.memo('mv:changed', () =>
        changedSamples(stored.stationUuid, sessionId, repeated),
      );
      for (const key of changed) newKeys.add(key);
    }

    for (const [reading, mv] of meterValues.entries()) {
      const mvTimestamp = mv.timestamp as string;
      const sampledValues = mv.sampledValue as Array<Record<string, unknown>> | undefined;
      if (sampledValues == null) continue;
      const energySamples: RegisterSample[] = [];
      const powerSamples: PhaseSample[] = [];
      const usableSamples = samples[reading] ?? [];

      for (const { measurand, value, unit, phase, location, context } of usableSamples) {
        // Session energy and idle state use the overall Outlet value of each
        // MeterValue, collected here and applied once after the loop, so
        // per-phase or Inlet samples never overwrite them.
        if ((location ?? DEFAULT_LOCATION) === DEFAULT_LOCATION) {
          if (measurand === DEFAULT_MEASURAND) {
            // Session energy and meter_start are in Wh; a kWh register is converted.
            const wh = energyToWh(value, unit);
            if (wh == null) {
              logger.warn(
                { stationId, unit, value },
                'Energy register reading with an unsupported unit; session energy not updated',
              );
            } else {
              energySamples.push({ value: wh, phase, context });
            }
          } else if (measurand === 'Power.Active.Import') {
            powerSamples.push({ value, phase });
          }
        }
      }

      // A reading of a session that stored no new sample is one the
      // station sent again (a resent MeterValues or TransactionEvent after
      // a reconnect, finding JB-6): the meter_values unique key already
      // holds it, so its energy, idle and notice effects ran with the first
      // delivery. Applying them again would set the energy back to an
      // older register reading. A reading without a usable value changes nothing.
      // Each key counts once: a message can list the same sample twice.
      const isNew = usableSamples.filter((s) => newKeys.delete(sampleKey({ ...s }))).length > 0;
      if (usableSamples.length === 0 || (sessionId != null && !isNew)) continue;
      projectedReadings++;

      // When the reading was taken and the energy of the session at it, from
      // the one judge of both (session-measurement.ts). Transaction-scoped
      // readings (TransactionEvent, 1.6 MeterValues with a transactionId)
      // belong to their own session while it is active, standalone ones on an
      // EVSE to the active session there. Memoized: a rerun sees the result of
      // the first run, with the energy before the reading.
      const targetSessionId =
        sessionId ??
        (evseUuid != null
          ? await attempt.memo(`mv:${String(reading)}:target`, () => activeSessionOnEvse(evseUuid))
          : null);
      const registers = registerEntry(energySamples);
      const energy =
        targetSessionId == null
          ? null
          : await attempt.memo(`mv:${String(reading)}:energy`, () =>
              measureSession(sql, {
                sessionId: targetSessionId,
                stationAt: new Date(messageAt),
                readingAt: new Date(mvTimestamp),
                arrival,
                end: !ending ? undefined : reading === meterValues.length - 1 ? 'last' : 'reading',
                samples: registers.map((r) => ({ ...r, stationAt: new Date(mvTimestamp) })),
              }),
            );
      const at = judgedText(energy?.at, mvTimestamp);
      const readingMs = new Date(at).getTime();

      // The session meter summary of this delivery (peak power, newest
      // state of charge), stored once after the loop.
      const summary = readingSummary(sampledValues);
      if (summary.powerW != null && (summaryPeakW == null || summary.powerW > summaryPeakW)) {
        summaryPeakW = summary.powerW;
      }
      if (
        summary.socPercent != null &&
        !Number.isNaN(readingMs) &&
        (summarySocAtMs == null || readingMs > summarySocAtMs)
      ) {
        summarySoc = summary.socPercent;
        summarySocAtMs = readingMs;
      }
      const currents = phaseCurrentReadings(sampledValues);
      if (
        currents.length > 0 &&
        !Number.isNaN(readingMs) &&
        (phaseReadingsAtMs == null || readingMs > phaseReadingsAtMs)
      ) {
        phaseReadings = currents;
        phaseReadingsAtMs = readingMs;
      }
      if (!Number.isNaN(readingMs) && (latestReadingMs == null || readingMs > latestReadingMs)) {
        latestReadingMs = readingMs;
        latestReadingEnergy = null;
        clockStands =
          energy?.kind === 'advance' &&
          readingMs === energy.lastRiseAt.getTime() &&
          (energy.energyWh ?? 0) - (energy.previousEnergyWh ?? 0) > SAME_MOMENT_WH;
      }

      // An idle period open for IDLE_NOTICE_MIN_SECONDS at this reading
      // notifies first, before this reading can end it (JB-2). Readings a
      // TransactionEvent carried are checked by its own projection, at the
      // event timestamp.
      if (session?.transactionId != null && source !== 'TransactionEvent') {
        await notify.dispatchDueIdlingNotification(
          session.id,
          stationId,
          session.transactionId,
          at,
        );
      }

      if (energy?.kind != null) {
        if (targetSessionId != null && readingMs === latestReadingMs) {
          latestReadingEnergy =
            energy.kind === 'stale'
              ? null
              : { sessionId: targetSessionId, energyWh: energy.energyWh ?? 0 };
        }
        if (energy.kind === 'jump' || energy.kind === 'corrected') {
          logger.warn(
            { stationId, sessionId: targetSessionId, registers },
            energy.kind === 'jump'
              ? 'Energy register jumped (meter reset or replacement); energy kept'
              : 'Energy register back at the readings before the last one; the last one was wrong',
          );
        }
        const prevEnergyWh = energy.previousEnergyWh ?? -1;

        // Flat energy reading idle detection (Priority 3 fallback).
        // If energy_delivered_wh did not change after this reading and has not
        // risen for a full sample interval (isFlatEnergyReading), no power is
        // flowing. A sample sent a moment after a periodic one (clock-aligned,
        // transaction end) shows almost no new energy while the EV charges,
        // so it opens nothing (finding J3).
        // The idle_started_at IS NULL guard ensures higher-priority signals are not overwritten.
        // Neither meter fallback opens a period while the session's connector
        // is faulted, suspended by the station (suspended_evse), finishing
        // (1.6), or in OCPP 2.1 Idle or EVConnected: idle fees accrue only
        // while the EV suspends. Neither fallback opens or closes a period
        // for a reading older than the newest status the station reported
        // for the session's EVSE, or the event's EVSE for a session without
        // one (connectors.status_reported_at): a reading replayed from an
        // offline queue after a live status is stale.
        // Only a reading that fits the one before counts: a stale (older) or
        // first reading, a replaced meter (TC-T2-07) and one that does not fit
        // open and close nothing.
        if (
          eventChargingState == null &&
          energy.kind === 'advance' &&
          energy.energyWh != null &&
          prevEnergyWh >= 0
        ) {
          const newEnergyWh = energy.energyWh;
          if (Math.abs(newEnergyWh - prevEnergyWh) < 1) {
            const flat = isFlatEnergyReading({
              previousEnergyWh: prevEnergyWh,
              energyWh: newEnergyWh,
              lastRiseAt: energy.lastRiseAt,
              readingAt: energy.at,
            });
            // Energy flat for a full interval: mark idle if not already set
            if (flat) {
              await attempt.memo(
                `mv:${String(reading)}:energy-idle-open`,
                () => sql`
                UPDATE charging_sessions
                SET idle_started_at = ${at}, updated_at = now()
                WHERE station_id = ${stationUuid} AND status = 'active' AND idle_started_at IS NULL
                  AND (id = ${sessionId} OR (${sessionId}::text IS NULL AND evse_id = ${evseUuid}))
                  AND NOT EXISTS (
                    SELECT 1 FROM transaction_events te
                    WHERE te.session_id = charging_sessions.id
                      AND te.payload->>'chargingState' IS NOT NULL
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM connectors c
                    WHERE (c.id = charging_sessions.connector_id
                      OR (charging_sessions.connector_id IS NULL AND c.evse_id = charging_sessions.evse_id))
                      AND c.status IN (${sql.unsafe(statusListSql(NOT_IDLE_BY_CAR_STATUSES))})
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM connectors c
                    WHERE c.evse_id = COALESCE(charging_sessions.evse_id, ${evseUuid})
                      AND c.status_reported_at > ${mvTimestamp}::timestamptz
                  )
              `,
              );
            }
          } else {
            // Energy increased: accumulate idle time and clear idle_started_at,
            // unless the station reports this idle period (see below).
            await attempt.memo(
              `mv:${String(reading)}:energy-idle-close`,
              () => sql`
              UPDATE charging_sessions
              SET idle_minutes = idle_minutes + GREATEST(0, EXTRACT(EPOCH FROM (${at}::timestamptz - idle_started_at)) / 60),
                  idle_started_at = NULL,
                  updated_at = now()
              WHERE station_id = ${stationUuid} AND status = 'active' AND idle_started_at IS NOT NULL
                AND (id = ${sessionId} OR (${sessionId}::text IS NULL AND evse_id = ${evseUuid}))
                AND idle_started_at <= ${at}::timestamptz
                AND NOT EXISTS (
                  SELECT 1 FROM transaction_events te
                  WHERE te.session_id = charging_sessions.id
                    AND te.payload->>'chargingState' IS NOT NULL
                )
                AND NOT EXISTS (
                  SELECT 1 FROM connectors c
                  WHERE (c.id = charging_sessions.connector_id
                    OR (charging_sessions.connector_id IS NULL AND c.evse_id = charging_sessions.evse_id))
                    AND c.status = 'suspended_ev'
                )
                AND NOT EXISTS (
                  SELECT 1 FROM connectors c
                  WHERE c.evse_id = COALESCE(charging_sessions.evse_id, ${evseUuid})
                    AND c.status_reported_at > ${mvTimestamp}::timestamptz
                )
            `,
            );
          }
        }
      }

      // Power-based idle detection (fallback for OCPP 1.6 and 2.1 stations
      // that never report chargingState: a reading carried by an event with
      // chargingState, or of a session whose events carried one, changes
      // nothing, JB-1). Only transaction-scoped readings update idle state.
      // A reading older than the newest projected register reading (an
      // offline replay) opens and closes nothing, and a close never ends a
      // period that opened after the reading (finding B11).
      const powerValue = overallValue(powerSamples);
      if (
        eventChargingState == null &&
        appliesToSession &&
        isTransactionScoped &&
        powerValue != null
      ) {
        if (powerValue === 0) {
          // No power flowing: mark idle start if not already set
          await attempt.memo(
            `mv:${String(reading)}:power-idle-open`,
            () => sql`
            UPDATE charging_sessions
            SET idle_started_at = ${at}, updated_at = now()
            WHERE station_id = ${stationUuid} AND status = 'active' AND idle_started_at IS NULL
              AND (id = ${sessionId} OR (${sessionId}::text IS NULL AND evse_id = ${evseUuid}))
              AND (meter_last_register_at IS NULL OR meter_last_register_at <= ${at}::timestamptz)
              AND NOT EXISTS (
                SELECT 1 FROM transaction_events te
                WHERE te.session_id = charging_sessions.id
                  AND te.payload->>'chargingState' IS NOT NULL
              )
              AND NOT EXISTS (
                SELECT 1 FROM connectors c
                WHERE (c.id = charging_sessions.connector_id
                  OR (charging_sessions.connector_id IS NULL AND c.evse_id = charging_sessions.evse_id))
                  AND c.status IN (${sql.unsafe(statusListSql(NOT_IDLE_BY_CAR_STATUSES))})
              )
              AND NOT EXISTS (
                SELECT 1 FROM connectors c
                WHERE c.evse_id = COALESCE(charging_sessions.evse_id, ${evseUuid})
                  AND c.status_reported_at > ${mvTimestamp}::timestamptz
              )
          `,
          );
        } else {
          // Power resumed: accumulate idle time and clear idle_started_at.
          // The meter fallbacks never end a period the station reports: while
          // the session's connector is suspended_ev (1.6 SuspendedEV status)
          // only the station's next state ends it, and a 2.1 session that
          // reports chargingState never takes the fallbacks (JB-1).
          await attempt.memo(
            `mv:${String(reading)}:power-idle-close`,
            () => sql`
            UPDATE charging_sessions
            SET idle_minutes = idle_minutes + GREATEST(0, EXTRACT(EPOCH FROM (${at}::timestamptz - idle_started_at)) / 60),
                idle_started_at = NULL,
                updated_at = now()
            WHERE station_id = ${stationUuid} AND status = 'active' AND idle_started_at IS NOT NULL
              AND (id = ${sessionId} OR (${sessionId}::text IS NULL AND evse_id = ${evseUuid}))
              AND idle_started_at <= ${at}::timestamptz
              AND (meter_last_register_at IS NULL OR meter_last_register_at <= ${at}::timestamptz)
              AND NOT EXISTS (
                SELECT 1 FROM transaction_events te
                WHERE te.session_id = charging_sessions.id
                  AND te.payload->>'chargingState' IS NOT NULL
              )
              AND NOT EXISTS (
                SELECT 1 FROM connectors c
                WHERE (c.id = charging_sessions.connector_id
                  OR (charging_sessions.connector_id IS NULL AND c.evse_id = charging_sessions.evse_id))
                  AND c.status = 'suspended_ev'
              )
              AND NOT EXISTS (
                SELECT 1 FROM connectors c
                WHERE c.evse_id = COALESCE(charging_sessions.evse_id, ${evseUuid})
                  AND c.status_reported_at > ${mvTimestamp}::timestamptz
              )
          `,
          );
        }
      }
    }

    // Session meter summary (peak power, last state of charge): one guarded
    // UPDATE per delivery, so it outlives the meter_values retention. Not in
    // the energy UPDATE above, which runs only for register readings of an
    // active session and skips older readings. The matched session takes it
    // in any status, else the EVSE's active session, as session energy.
    if (appliesToSession && (summaryPeakW != null || summarySoc != null)) {
      const reading = {
        peakPowerW: summaryPeakW,
        socPercent: summarySoc,
        socAt: summarySocAtMs != null ? new Date(summarySocAtMs) : null,
      };
      const summaryStationUuid = stationUuid;
      await attempt.memo('mv:summary', () =>
        applySessionMeterSummary(sql, {
          stationUuid: summaryStationUuid,
          sessionId,
          evseUuid,
          reading,
        }),
      );
    }

    // The phases the session charges on, for the per-phase load management
    // split. Readings under 1 A on every line (a paused EV) change nothing.
    const phases = phasesFromReadings(phaseReadings, null);
    if (appliesToSession && phases != null) {
      const phasesStationUuid = stationUuid;
      try {
        const phasesChanged = await attempt.memo('mv:phases', () =>
          recordSessionPhases(sql, {
            stationUuid: phasesStationUuid,
            sessionId,
            evseUuid,
            phases,
          }),
        );
        if (phasesChanged) recomputeLoadManagement(stationId, 'ev_phases_changed');
      } catch (err: unknown) {
        logger.warn({ err, stationId, sessionId }, 'Recording the session phases failed');
      }
    }

    // Notify for all MeterValues (both standalone and transaction-scoped).
    // Cost recalculation and session updates follow below when active sessions exist.

    // Update the running cost of active sessions for this station from their
    // price snapshots. JOIN to charging_stations so the CostUpdated dispatch
    // path below has the transactionId and ocpp_protocol without a second SQL
    // round-trip per cost-change event.
    // Every reading was a resend: the running cost was updated when they
    // first arrived.
    const resent = sessionId != null && projectedReadings === 0;
    // The station still meters a transaction the CSMS asked it to stop.
    const stoppedSessionId =
      resent || ending
        ? null
        : (sessionId ?? (evseUuid != null ? await latestSessionIdOnEvse(evseUuid) : null));
    if (stoppedSessionId != null) {
      await attempt.memo('mv:repeat-stop', () =>
        repeatSessionStop(deps, stationId, stoppedSessionId),
      );
    }
    const activeSessions =
      appliesToSession && !resent
        ? await attempt.memo(
            'mv:active-sessions',
            () => sql`
          SELECT cs.id, cs.transaction_id, cs.tariff_id, cs.driver_id, cs.token_id,
                 cs.charging_kind,
                 COALESCE(cs.pricing_group_id,
                   (SELECT t.pricing_group_id FROM tariffs t WHERE t.id = cs.tariff_id)
                 ) AS pricing_group_id,
                 cs.payment_gate_due_at,
                 cs.tariff_price_per_kwh, cs.tariff_price_per_minute, cs.tariff_price_per_session,
                 cs.tariff_idle_fee_price_per_minute, cs.tariff_reservation_fee_per_minute,
                 cs.tariff_tax_rate,
                 cs.energy_delivered_wh, cs.current_cost_cents, cs.cost_ceiling_cents,
                 cs.idle_started_at, cs.idle_minutes, st.ocpp_protocol,
                 cs.billing_mode, cs.billing_fleet_id, cs.stopped_reason, cs.energy_limit_wh,
                 cs.limits_saved_at,
                 f.credit_limit_cents AS fleet_credit_limit_cents,
                 (cs.billing_mode IS NOT NULL AND (cs.cost_ceiling_cents IS NOT NULL
                   OR f.credit_limit_cents IS NOT NULL OR f.monthly_spend_limit_cents IS NOT NULL
                   OR f.member_monthly_spend_limit_cents IS NOT NULL
                   OR EXISTS (SELECT 1 FROM driver_tokens lt WHERE lt.id = cs.token_id
                              AND lt.monthly_limit_cents IS NOT NULL)
                   OR EXISTS (SELECT 1 FROM money_limit_changes ml
                              WHERE (ml.fleet_id = f.id OR ml.token_id = cs.token_id)
                                AND ml.replaced_at >= cs.started_at))) AS money_limited,
                 (f.daily_session_limit IS NOT NULL OR f.concurrent_session_limit IS NOT NULL
                   OR f.monthly_energy_limit_kwh IS NOT NULL OR f.monthly_spend_limit_cents IS NOT NULL
                   OR f.member_monthly_spend_limit_cents IS NOT NULL) AS fleet_has_usage_limits,
                 CASE WHEN cs.energy_limit_wh IS NOT NULL OR f.id IS NOT NULL THEN
                   (SELECT dt.fleet_id FROM driver_tokens dt WHERE dt.id = cs.token_id)
                 END AS card_fleet_id
          FROM charging_sessions cs
          JOIN charging_stations st ON st.id = cs.station_id
          LEFT JOIN fleets f ON f.id = cs.billing_fleet_id AND cs.billing_mode = 'account'
          WHERE cs.station_id = ${stationUuid} AND cs.status = 'active'
            -- A free vend session costs nothing while it runs, as at its end.
            AND NOT cs.free_vend
            AND (cs.tariff_id IS NOT NULL OR cs.energy_limit_wh IS NOT NULL)
            AND (cs.id = ${sessionId} OR (${sessionId}::text IS NULL AND cs.evse_id = ${evseUuid}))
        `,
          )
        : [];

    const splitBillingEnabled = await isSplitBillingEnabled();
    for (const session of activeSessions) {
      const sessionId = session.id as string;
      const now = new Date();
      const energyWh = Number(session.energy_delivered_wh ?? 0);

      // Measured before a lowered limit was saved: priced at its own time, billed up to
      // the limit of that time.
      const limitsSavedMs =
        session.limits_saved_at != null
          ? new Date(session.limits_saved_at as string | Date).getTime()
          : null;
      const beforeLimit =
        limitsSavedMs != null && latestReadingMs != null && latestReadingMs <= limitsSavedMs;
      // A reading that arrives live was taken now, whatever the clock of the station says:
      // the stop goes by its arrival. One from the queue, or the first of a connection,
      // which may have waited too, is judged by its time, unless its clock stands still.
      const waited = !clockStands && (arrival.queued || arrival.first === true);
      const stopAt =
        waited && latestReadingMs != null ? new Date(latestReadingMs) : arrival.receivedAt;

      // Usage limit alerts while charging: for an account session whose
      // billing fleet has a usage limit, or a session with an energy limit
      // (of its card or fleet). Fire-and-forget and fail-open (P9).
      const accountFleetId =
        session.billing_mode === 'account' ? (session.billing_fleet_id as string | null) : null;
      const trackUsageNotices = (): void => {
        if (
          ending ||
          session.stopped_reason != null ||
          !(
            (accountFleetId != null && session.fleet_has_usage_limits === true) ||
            session.energy_limit_wh != null
          )
        ) {
          return;
        }
        const cardFleetId = session.card_fleet_id as string | null;
        trackRunningUsageLimitNotices(
          deps,
          {
            tokenId: cardFleetId != null ? (session.token_id as string | null) : null,
            fleetId: accountFleetId,
            driverId: accountFleetId != null ? (session.driver_id as string | null) : null,
            cardFleetId,
          },
          state.fleetCredit,
        );
      };

      // Energy limit of the card or the fleet (stamped at the start): the
      // session stops at the first checked reading where the month's
      // energy, this session included, reaches the limit. Billed up to the
      // stop. Runs for every session with an energy limit, with or without
      // a tariff (a free session's energy counts toward the limit too). The
      // read runs at most once a minute per session, and always at a reading
      // where the session's own energy reaches the energy left it was
      // stamped with. The stop repeats like every other (repeatSessionStop).
      const stopAtEnergyLimit = async (): Promise<void> => {
        const energyTxId = session.transaction_id as string | null;
        if (
          ending ||
          (limitsSavedMs != null && stopAt.getTime() <= limitsSavedMs) ||
          session.energy_limit_wh == null ||
          energyTxId == null ||
          session.stopped_reason != null
        ) {
          return;
        }
        const checkAtMs = Date.now();
        const ownEnergyReached = energyWh >= Number(session.energy_limit_wh);
        if (!state.energyLimit.due(sessionId, checkAtMs) && !ownEnergyReached) return;
        state.energyLimit.markSent(sessionId, checkAtMs);
        const target = {
          sessionId,
          transactionId: energyTxId,
          ocppStationId: stationId,
          stationDbId: stationUuid,
        };
        if (!(await sessionEnergyLimitReached(sql, sessionId, logger))) return;
        logger.info({ sessionId, energyWh }, 'Energy limit reached, stopping the transaction');
        await stopSessionForPayment(deps, target, 'UsageLimit', { atCeiling: true });
      };

      // A session without a tariff has no running cost: only its energy
      // limit is checked (it reached this loop because it has one).
      if (session.tariff_id == null) {
        trackUsageNotices();
        await stopAtEnergyLimit();
        continue;
      }

      // Split billing: when the tariff that applies at the newest reading
      // (its timestamp, at most now; finding B5) differs from the one of the
      // open segment, close that segment and open one priced from the new
      // tariff at that reading. The session's energy so far selects an
      // energy-threshold tariff once the threshold is crossed. Under the
      // session row lock, with a compare-and-set close, so a concurrent
      // boundary job switch never opens a second segment (finding B1); a
      // reading not after the open segment's start switches nothing. The
      // session keeps the tariff snapshot it started with.
      if (splitBillingEnabled) {
        // Only within the pricing group the session started in (B7): an
        // assignment or fleet membership change applies to the next session.
        const switchAt = eventTimeAtMostNow(
          latestReadingMs != null ? new Date(latestReadingMs) : null,
          now,
        );
        const currentTariff = await resolveStationTariff(
          {
            stationUuid,
            driverUuid: session.driver_id as string | null,
            at: switchAt,
            sessionEnergyKwh: energyWh / 1000,
            pricingGroupId: session.pricing_group_id as string | null,
            // Within the session's charging kind: a DC session never moves
            // onto an AC tariff.
            chargingKind: sessionChargingKind(session.charging_kind),
          },
          sql,
        );
        if (currentTariff != null) {
          const switched = await switchTariffSegment(sql, {
            sessionId,
            tariff: currentTariff,
            at: switchAt,
            energyWh,
            readingEnergyWh:
              latestReadingEnergy?.sessionId === sessionId ? latestReadingEnergy.energyWh : null,
          });
          if (switched != null) {
            // A station that calculates the cost locally gets the tariff
            // that applies from now, unless its tariff already describes it
            // (I11). Fail-open inside: billing follows the segments.
            await sendSessionTariffChange(sql, pubsub, { sessionId, at: now, energyWh });
            // A session that started free and moved to a paid tariff runs
            // the payment gate now (B3): a card hold, or a stop by the gate
            // rules.
            if (isFreeToPaidSwitch(sessionStartTariff(session), currentTariff)) {
              await runSegmentPaymentGate(deps, sessionId, currentTariff, {
                transactionEnded: ending,
              });
            }
          }
        }
      }

      // The worker's tariff boundary job moved this session from a free to
      // a paid tariff: the gate runs here, once per mark (claimed below).
      if (session.payment_gate_due_at != null) {
        await runDuePaymentGate(deps, sessionId);
      }

      if (ending) continue;

      // The running cost, from the one cost assembly the final cost uses
      // (segments, idle grace, and the reservation holding fee).
      const measuredAt = latestReadingMs != null ? new Date(latestReadingMs) : now;
      const priced = await priceSessionAt(sql, sessionId, beforeLimit ? measuredAt : now, energyWh);
      if (priced == null) {
        await stopAtEnergyLimit();
        continue;
      }

      // Under a money limit of its fleet or RFID card the cost is stored up to
      // what the limit leaves, and the limit decides whether the session goes
      // on (`features/fleet-billing.md`, "Money limits of running sessions").
      let breakdown = priced;
      let stopFor: MoneyLimitKind | null = null;
      if (session.money_limited === true) {
        const charge = await chargeUnderLimits(sql, sessionId, priced, { measuredAt, stopAt });
        if (charge == null) continue;
        ({ breakdown, stopFor } = charge);
      } else if (!(await storeRunningCost(sql, sessionId, priced))) continue;
      const totalCents = breakdown.grossCents;
      const previousCostCents = session.current_cost_cents as number | null;

      // The TransactionEvent projection renders the screen before this cost is
      // stored, so render it again with the new energy and cost.
      if (previousCostCents !== totalCents) {
        await notify.publishStationMessageTransaction(
          { stationUuid, stationId, protocol: session.ocpp_protocol as string | null },
          sessionId,
          'updated',
          null,
        );
      }

      // Fleet credit limit notices: a running account session's
      // cost raises its fleet's exposure, so the warning and reached notices
      // also go out while it charges, once per fleet and month each (the
      // claim in dispatchFleetCreditLimitNotices). Only for a fleet with a
      // limit and a changed cost; read without the fleet lock, nothing is
      // reserved. Fire-and-forget and fail-open (P9).
      if (
        previousCostCents !== totalCents &&
        session.billing_mode === 'account' &&
        session.billing_fleet_id != null &&
        session.fleet_credit_limit_cents != null
      ) {
        trackRunningFleetCreditNotices(deps, session.billing_fleet_id as string, state.fleetCredit);
      }

      trackUsageNotices();

      // A money limit that is used up stops the session. A guest's card hold
      // (the authorization is the ceiling for the cost, C25) and a prepaid
      // token's credit (C17.FR.03) are the ceiling of their session, stamped by
      // the Started projection, and the cost assembly bills at most that. OCPP
      // 1.6 and 2.0.1 have no transaction limit: the CSMS stops the transaction
      // once the cost reaches the ceiling. An OCPP 2.1 station got it as
      // transactionLimit.maxCost and suspends itself (E16.FR.05), keeping the
      // transaction open until the driver unplugs: the CSMS stops it only when a
      // later reading finds the ceiling already reached and the station never
      // reported CostLimitReached (it ignores or does not support the limit,
      // E16.FR.12, P11).
      const stopTxId = session.transaction_id as string | null;
      const billingMode = session.billing_mode as string | null;
      const ceilingCents =
        billingMode == null && session.cost_ceiling_cents != null
          ? Number(session.cost_ceiling_cents)
          : null;
      if (stopTxId != null && session.stopped_reason == null) {
        const atCeiling =
          ceilingCents != null &&
          totalCents >= ceilingCents &&
          (!isOcpp21(session.ocpp_protocol as string | null) ||
            (previousCostCents != null &&
              previousCostCents >= ceilingCents &&
              !(await costLimitReported(sql, sessionId))));
        if (stopFor != null || atCeiling) {
          const reason = ceilingStopReason({
            billingMode,
            tokenId: session.token_id as string | null,
            limit: stopFor,
          });
          logger.info(
            {
              sessionId,
              totalCents,
              pricedCents: priced.pricedGrossCents ?? priced.grossCents,
              protocol: session.ocpp_protocol as string | null,
              reason,
            },
            'Cost limit reached, stopping the transaction',
          );
          await stopSessionForPayment(
            deps,
            {
              sessionId,
              transactionId: stopTxId,
              ocppStationId: stationId,
              stationDbId: stationUuid,
            },
            reason,
            { atCeiling: true },
          );
        }
      }

      await stopAtEnergyLimit();

      // Send CostUpdated to station when cost changes (OCPP 2.x).
      // Throttled per session via state.costUpdated to keep dispatch volume
      // bounded under high MeterValues cadence.
      if (previousCostCents !== totalCents) {
        const nowMs = now.getTime();
        if (state.costUpdated.due(sessionId, nowMs)) {
          const txId = session.transaction_id as string | null;
          const protocol = session.ocpp_protocol as string | null;
          if (txId != null && isOcpp2x(protocol)) {
            try {
              await publishOcppCommand(pubsub, {
                stationId,
                action: 'CostUpdated',
                payload: {
                  totalCost: totalCents / 100,
                  transactionId: txId,
                },
              });
              state.costUpdated.markSent(sessionId, nowMs);
            } catch (err) {
              logger.debug(
                { err, sessionId },
                'CostUpdated command publish failed; continuing meter processing',
              );
            }
          }
        }
      }
    }

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('meter.values', stationUuid, siteId);
    // A MeterValues message of a session (OCPP 1.6, and 2.1 MeterValues with
    // a transactionId) refreshes its session page as a TransactionEvent
    // does through session.updated (sessions:read; meter.values is stations:read).
    if (source === 'MeterValues' && sessionId != null) {
      await notify.notifyChange('session.updated', stationUuid, siteId, sessionId);
      // An OCPP 1.6 session has no other message while it charges: its partner
      // saw 0 kWh until the end. Only a roaming session has a partner.
      if (await isRoamingEnabled()) {
        const roaming = await sql`
          SELECT 1 FROM charging_sessions WHERE id = ${sessionId} AND is_roaming
        `;
        if (roaming.length > 0) await notify.notifyOcpiPush('session', { sessionId });
      }
    }
  }

  // Refreshes a station tab (Firmware, Configurations) after its rows were
  // written. The site read sits inside the try: a failed lookup or publish
  // never replaces the projection's own result or error (fail-open).
  async function notifyStationTab(eventType: string, stationUuid: string): Promise<void> {
    try {
      await notify.notifyChange(eventType, stationUuid, await lookups.resolveSiteId(stationUuid));
    } catch (err) {
      logger.debug(
        { err, eventType, stationUuid },
        'Station tab refresh notice failed; continuing',
      );
    }
  }

  // Refreshes the campaign progress views: always on a station change, plus a
  // separate event when the campaign itself completed. The station's site
  // scopes the event on the operator SSE stream.
  async function notifyFirmwareCampaignChange(
    stationUuid: string,
    campaignId: string,
    campaignCompleted: boolean,
  ): Promise<void> {
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('firmwareCampaign.stationUpdated', stationUuid, siteId, null, {
      campaignId,
    });
    if (campaignCompleted) {
      await notify.notifyChange('firmwareCampaign.completed', stationUuid, siteId, null, {
        campaignId,
      });
    }
  }

  const firmwarePublication = {
    sql,
    pubsub,
    logger,
    notifyCampaign: notifyFirmwareCampaignChange,
  };

  // A Local Controller's progress publishing campaign firmware for its members.
  safeSubscribe('ocpp.PublishFirmwareStatusNotification', async (event: DomainEvent) => {
    const requestId = event.payload.requestId;
    if (typeof requestId !== 'number') return;
    const controllerStationId = await lookups.resolveStationUuid(event.aggregateId);
    if (controllerStationId == null) return;
    await applyFirmwarePublicationStatus(firmwarePublication, {
      controllerStationId,
      requestId,
      status: String(event.payload.status),
      location: event.payload.location,
    });
  });

  safeSubscribe('command.PublishFirmware', async (event: DomainEvent) => {
    const request = event.payload.request as { requestId?: unknown } | undefined;
    if (typeof request?.requestId !== 'number') return;
    const outcome = publishFirmwareCommandOutcome(event.payload);
    if (outcome == null) return;
    const controllerStationId = await lookups.resolveStationUuid(event.aggregateId);
    if (controllerStationId == null) return;
    await applyFirmwarePublicationStatus(firmwarePublication, {
      controllerStationId,
      requestId: request.requestId,
      status: outcome,
      location: null,
    });
  });

  safeSubscribe('ocpp.FirmwareStatusNotification', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const status = payload.status as string;
    const fwRequestId = (payload.requestId as number | undefined) ?? null;
    const fwStatusInfo = payload.statusInfo != null ? sql.json(asJson(payload.statusInfo)) : null;
    const terminalStatuses = [...FIRMWARE_UPDATE_TERMINAL_STATUSES];

    // Persist to firmware_updates and capture its campaign_id atomically via
    // RETURNING. Doing the campaign lookup as a separate SELECT after the
    // UPDATE is racy for the OCPP 1.6 path -- the same WHERE clause that
    // selects the in-flight non-terminal row excludes it once it flips to a
    // terminal status like "Installed", so the lookup misses and the campaign
    // update is silently skipped.
    //
    // Idle belongs to no update: a station sends it in answer to a
    // TriggerMessage when no update runs (2.1 L01.FR.25, 1.6 TriggerMessage),
    // without a requestId. It adds no history row and changes none.
    let linkedCampaignId: string | null = null;
    let staleReport = false;
    if (status === 'Idle') {
      // Nothing to persist.
    } else if (fwRequestId != null) {
      // 2.1 and 1.6 signed path: single upsert keyed by (station, requestId)
      // so two concurrent status notifications cannot race a UPDATE-miss +
      // dual INSERT into a unique-constraint crash. firmware_url is only set on
      // insert (left alone on conflict) so an orphan placeholder does not
      // overwrite the real URL recorded by the command.UpdateFirmware
      // projection. A finished update is sticky (P5): a late or replayed
      // report does not move it back, and changes nothing else either.
      const upserted = await sql<Array<{ campaign_id: string | null }>>`
        INSERT INTO firmware_updates (station_id, request_id, firmware_url, status, status_info, initiated_at, last_status_at)
        VALUES (${stationUuid}, ${fwRequestId}, 'unknown', ${status}, ${fwStatusInfo}, now(), now())
        ON CONFLICT (station_id, request_id) WHERE request_id IS NOT NULL DO UPDATE
        SET status = EXCLUDED.status,
            status_info = EXCLUDED.status_info,
            last_status_at = now(),
            updated_at = now()
        WHERE firmware_updates.status IS NULL
           OR firmware_updates.status::text <> ALL(${terminalStatuses}::text[])
        RETURNING campaign_id
      `;
      if (upserted.length === 0) {
        // The clock ended the update, but the station runs it: its campaign stays as it is, and
        // the state of the station below is the real one.
        staleReport = !(await recordLateFirmwareReport(sql, {
          stationUuid,
          requestId: fwRequestId,
          status,
        }));
      } else {
        linkedCampaignId = upserted[0]?.campaign_id ?? null;
      }
    } else if (!(await recordLateFirmwareReport(sql, { stationUuid, requestId: null, status }))) {
      // 1.6 path: no requestId, update most recent non-terminal row for this station, unless the
      // report is about an update the clock ended (recorded above)
      const updated = await sql<Array<{ campaign_id: string | null }>>`
        UPDATE firmware_updates
        SET status = ${status}, status_info = ${fwStatusInfo}, last_status_at = now(), updated_at = now()
        WHERE id = (
          SELECT id FROM firmware_updates
          WHERE station_id = ${stationUuid}
            AND (status IS NULL OR status::text <> ALL(${terminalStatuses}::text[]))
          ORDER BY created_at DESC LIMIT 1
        )
        RETURNING campaign_id
      `;
      if (updated.length === 0) {
        await sql`
          INSERT INTO firmware_updates (station_id, firmware_url, status, status_info, initiated_at, last_status_at)
          VALUES (${stationUuid}, 'unknown', ${status}, ${fwStatusInfo}, now(), now())
        `;
      } else {
        linkedCampaignId = updated[0]?.campaign_id ?? null;
      }
    }
    if (staleReport) {
      logger.info(
        { stationId: event.aggregateId, status, requestId: fwRequestId },
        'FirmwareStatusNotification for a finished update ignored',
      );
      return;
    }

    // A firmware install takes the station out of service while it runs and
    // faults it when it fails, until the next install or an operator enable.
    // Idle and DownloadFailed mean no install is running, so they end one that
    // never reported its outcome but keep a failed one.
    let fwChange: { availabilityChanged: boolean } | null = null;
    if (status === 'Installing') {
      fwChange = await setStationFirmwareState(sql, stationUuid, 'installing');
    } else if (
      status === 'InstallationFailed' ||
      status === 'InvalidSignature' ||
      status === 'InstallVerificationFailed'
    ) {
      fwChange = await setStationFirmwareState(sql, stationUuid, 'failed');
    } else if (status === 'Installed') {
      fwChange = await setStationFirmwareState(sql, stationUuid, null);
      await markLimitChecksOutOfDate(stationUuid);
    } else if (status === 'Idle' || status === 'DownloadFailed') {
      fwChange = await clearStationFirmwareInstalling(sql, stationUuid);
    }
    if (fwChange?.availabilityChanged === true) {
      await notify.notifyChange(
        'station.status',
        stationUuid,
        await lookups.resolveSiteId(stationUuid),
      );
      // A finished or ended install frees the station with no connector change.
      await checkStationWatches(stationUuid);
    }

    // Update firmware campaign station status if the row we just updated was
    // linked to a campaign. Scoping by campaign_id (resolved via the RETURNING
    // above, not a separate lookup) prevents an unrelated active campaign from
    // being prematurely flipped to "completed" by status reports from this
    // station. The helper keeps installed and failed stations sticky and
    // completes the campaign (with its audit entry) once every station is
    // terminal.
    const campaignStatus = FIRMWARE_STATUS_TO_CAMPAIGN_STATION[status];
    if (campaignStatus != null && linkedCampaignId != null) {
      const { campaignCompleted } = await applyFirmwareCampaignStationStatus(sql, {
        campaignId: linkedCampaignId,
        stationUuid,
        status: campaignStatus,
        errorInfo: status,
        actor: 'ocpp',
        actorLabel: 'FirmwareStatusNotification auto-complete',
      });
      await notifyFirmwareCampaignChange(stationUuid, linkedCampaignId, campaignCompleted);
    }

    // The station Firmware tab: its firmware_updates rows are written above.
    await notifyStationTab('station.firmware', stationUuid);
  });

  safeSubscribe('ocpp.SecurityEventNotification', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const secType = (payload.type as string | undefined) ?? '';
    const secTimestamp = (payload.timestamp as string | undefined) ?? new Date().toISOString();
    const techInfo = (payload.techInfo as string | undefined) ?? null;
    const severity = getSecuritySeverity(secType);
    // `security_events` is the single source of truth for OCPP-reported
    // security events. The prior duplicate write to `connection_logs` with a
    // `security:` prefix was never read by the Security tab (its filter
    // excluded that prefix) so it was dead data; the unified UNION in
    // `/security-logs` reads from this table directly.
    await sql`
      INSERT INTO security_events (station_id, type, severity, timestamp, tech_info)
      VALUES (${stationUuid}, ${secType}, ${severity}, ${secTimestamp}, ${techInfo})
    `;

    // Auto-disable station on critical security events
    if (severity === 'critical') {
      const autoDisable = await isAutoDisableOnCriticalEnabled();
      if (autoDisable) {
        const [prior] = await sql`
          SELECT availability, disabled_reason FROM charging_stations WHERE id = ${stationUuid}
        `;
        const priorAvailability =
          prior != null && prior.disabled_reason == null
            ? (prior.availability as string)
            : undefined;
        if (priorAvailability != null) {
          const disableChange = await setStationDisabled(sql, stationUuid, 'security');
          if (disableChange.availabilityChanged) {
            await notify.notifyChange(
              'station.status',
              stationUuid,
              await lookups.resolveSiteId(stationUuid),
            );
          }
          // Tell the station too, as an operator disable does. No version: the
          // command listener translates it for 1.6 (ChangeAvailability on
          // connector 0). Fail-open: the disable is already stored.
          try {
            await publishOcppCommand(pubsub, {
              stationId: event.aggregateId,
              action: 'ChangeAvailability',
              payload: { operationalStatus: 'Inoperative' },
            });
          } catch (err) {
            logger.warn({ err, stationUuid }, 'ChangeAvailability after security disable failed');
          }
        }
        if (priorAvailability != null) {
          // Record the system-initiated availability flip so the History tab
          // has a forensic trail and operators can correlate the disable
          // with the triggering security event. `writeAudit` is fail-open
          // (logs and continues) so a stray audit error never blocks the
          // OCPP response path that already returned.
          await writeAudit(
            { table: stationAuditLog, idColumn: 'station_id' },
            {
              entityId: stationUuid,
              entityIdSnapshot: stationUuid,
              action: 'updated',
              actor: 'system',
              actorLabel: `security-critical:${secType}`,
              before: { availability: priorAvailability },
              after: { availability: 'unavailable' },
              notes: `Auto-disabled by critical SecurityEventNotification: ${secType}`,
            },
            undefined,
            logger,
          );
        }
      }
    }

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.securityEvent', stationUuid, siteId);
  });

  safeSubscribe('ocpp.ReservationStatusUpdate', async (event: DomainEvent) => {
    await projectReservationStatusUpdate(deps, event);
  });

  // ---- Payment Projections ----

  // Retried on a lost connection: one record per session (its unique key), and
  // each notice is sent once (`settlement:` keys).
  safeSubscribe(
    'ocpp.NotifySettlement',
    (event, attempt) => projectNotifySettlement(deps, event, attempt),
    { retryOnConnectionError: true },
  );

  // Retried on a lost connection: the outcome is kept (`settle:outcome`) and
  // each notice is sent once (`settle:` keys).
  safeSubscribe(
    'ocpp.TransactionEvent',
    async (event: DomainEvent, attempt: ProjectionAttempt) => {
      await settleTransactionEnded(deps, event, attempt);
    },
    { retryOnConnectionError: true },
  );

  // A session the CSMS ends because the station will not (superseded on its
  // EVSE, or unknown to the station): the normal end, then the settlement, in
  // one queued step. A session faulted or failed meanwhile is left alone (P5).
  // Retried on a lost connection: the status check is `memo('csms-end:status')`,
  // so a rerun after the end committed still settles, and the end and the
  // settlement use their own `ended:` and `settle:` steps.
  safeSubscribe(SESSION_ENDED_BY_CSMS, (e, attempt) => projector.endByCsms(e, attempt), {
    retryOnConnectionError: true,
  });

  // ---- OCPP Message Logging ----

  // Retried on a lost connection: the log INSERT runs once per event, and the
  // liveness UPDATE is idempotent with its first result (was the station
  // offline) kept for the notifications.
  safeSubscribe(
    'ocpp.MessageLog',
    async (event: DomainEvent, attempt: ProjectionAttempt) => {
      const payload = event.payload;
      const stationId = payload.stationId as string;
      const direction = payload.direction as string;
      const messageType = payload.messageType as number;
      const messageId = payload.messageId as string;
      const action = (payload.action as string | null) ?? null;
      const messagePayload = payload.payload as Record<string, unknown> | undefined;
      const errorCode = (payload.errorCode as string | null) ?? null;
      const errorDescription = (payload.errorDescription as string | null) ?? null;

      // Resolve station UUID (use stationDbId if provided, otherwise look up)
      let stationUuid = payload.stationDbId as string | null;
      if (stationUuid == null) {
        stationUuid = await lookups.resolveStationUuid(stationId);
      }
      if (stationUuid == null) return;
      const loggedStationUuid = stationUuid;

      const inserted = await attempt.once(
        'message-log',
        () => sql`
          INSERT INTO ocpp_message_logs (station_id, direction, message_type, message_id, action, payload, error_code, error_description)
          SELECT ${loggedStationUuid}, ${direction}, ${messageType}, ${messageId}, ${action}, ${sql.json(asJson(messagePayload ?? {}))}, ${errorCode}, ${errorDescription}
          WHERE EXISTS (SELECT 1 FROM charging_stations WHERE id = ${loggedStationUuid})
        `,
      );
      if (inserted.count === 0) {
        lookups.invalidateStationCache(stationId);
        return;
      }

      // Any inbound message proves liveness (OCPP 2.1 G02.FR.04, OCPP 1.6 §4.6), so it
      // bumps last_heartbeat (the station's last activity, read by the offline sweep)
      // and marks online a station a late disconnect or the sweep marked offline.
      // A busy station writes the row at most once per LIVENESS_WRITE_INTERVAL_SECONDS:
      // the guard skips the write while the stored value is newer and the station is
      // online. A guard in SQL holds across OCPP pods and never delays a station
      // coming back online.
      let cameOnline = false;
      if (direction === 'inbound') {
        const [row] = await attempt.memo(
          'liveness',
          () => sql`
            WITH prev AS (SELECT is_online FROM charging_stations WHERE id = ${loggedStationUuid})
            UPDATE charging_stations
            SET last_heartbeat = now(), is_online = true,
              -- Coming back online changes the published OCPI EVSE status
              -- (UNKNOWN while offline), so it moves last_updated.
              updated_at = CASE WHEN is_online = false THEN now() ELSE updated_at END
            WHERE id = ${loggedStationUuid}
              AND (is_online = false OR last_heartbeat IS NULL
                OR last_heartbeat < now() - make_interval(secs => ${LIVENESS_WRITE_INTERVAL_SECONDS}))
            RETURNING (SELECT is_online FROM prev) AS was_online
          `,
        );
        cameOnline = row?.was_online === false;
      }

      const siteId = await lookups.resolveSiteId(stationUuid);
      if (cameOnline) {
        logger.info({ stationId }, 'Station marked online again by an inbound message');
        await notify.notifyChange('station.status', stationUuid, siteId);
        if (siteId != null) {
          await notify.notifyOcpiPush('location', { siteId });
        }
      }
      await notify.notifyChange('ocpp.message', stationUuid, siteId);
    },
    // A bounded number of log entries wait per station lane; state
    // projections of the lane are never dropped.
    { retryOnConnectionError: true, maxPendingPerLane: MESSAGE_LOG_MAX_PENDING_PER_LANE },
  );

  // --- Display Message Projection ---

  safeSubscribe('ocpp.NotifyDisplayMessages', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const messageInfo = payload.messageInfo as Array<Record<string, unknown>> | undefined;
    if (messageInfo == null || messageInfo.length === 0) return;

    for (const msg of messageInfo) {
      const messageId = msg.id as number;
      // The station lists its automatic messages too; they have no row here.
      if (isStationMessageSlot(messageId)) continue;
      const priority = getString(msg, 'priority') ?? 'NormalCycle';
      const messageContent = msg.message as Record<string, unknown> | undefined;
      const content = messageContent != null ? (getString(messageContent, 'content') ?? '') : '';
      const format =
        messageContent != null ? (getString(messageContent, 'format') ?? 'UTF8') : 'UTF8';
      const language = messageContent != null ? getString(messageContent, 'language') : null;
      const state = getString(msg, 'state');
      const startDateTime = getString(msg, 'startDateTime');
      const endDateTime = getString(msg, 'endDateTime');
      const transactionId = getString(msg, 'transactionId');
      const display = msg.display as Record<string, unknown> | undefined;
      const displayEvse = display?.evse as Record<string, unknown> | undefined;
      const evseId = displayEvse?.id as number | undefined;

      const dmInserted = await sql`
        INSERT INTO display_messages (station_id, ocpp_message_id, priority, status, state, format, language, content, start_date_time, end_date_time, transaction_id, evse_id)
        SELECT ${stationUuid}, ${messageId}, ${priority}, 'accepted', ${state}, ${format}, ${language}, ${content}, ${startDateTime}, ${endDateTime}, ${transactionId}, ${evseId ?? null}
        WHERE EXISTS (SELECT 1 FROM charging_stations WHERE id = ${stationUuid})
        ON CONFLICT (station_id, ocpp_message_id) DO UPDATE SET
          priority = EXCLUDED.priority,
          content = EXCLUDED.content,
          format = EXCLUDED.format,
          language = EXCLUDED.language,
          state = EXCLUDED.state,
          start_date_time = EXCLUDED.start_date_time,
          end_date_time = EXCLUDED.end_date_time,
          transaction_id = EXCLUDED.transaction_id,
          evse_id = EXCLUDED.evse_id,
          status = 'accepted',
          updated_at = now()
      `;
      if (dmInserted.count === 0) {
        lookups.invalidateStationCache(event.aggregateId);
        return;
      }
    }

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('displayMessage.updated', stationUuid, siteId);
  });

  // The command listener publishes these with the station's reply for every
  // SetDisplayMessage and ClearDisplayMessage it sends, including commands queued
  // while the station was offline and sent on reconnect, where no API caller is
  // waiting for the reply. Station message slots (9000+) have no display_messages
  // row and match nothing.
  safeSubscribe('command.SetDisplayMessage', async (event: DomainEvent) => {
    const request = event.payload.request as Record<string, unknown> | undefined;
    const message = request?.['message'] as Record<string, unknown> | undefined;
    const messageId = message?.['id'];
    const response = event.payload.response as Record<string, unknown> | undefined;
    const status = response?.['status'];
    if (typeof messageId !== 'number' || typeof status !== 'string') return;

    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    // Only a pending row takes the reply, so a late reply cannot revive a
    // cleared row or overwrite one the station already reported.
    const newStatus = status === 'Accepted' ? 'accepted' : 'rejected';
    const updated = await sql`
      UPDATE display_messages
      SET status = ${newStatus}, ocpp_response = ${sql.json(asJson(response))}, updated_at = now()
      WHERE station_id = ${stationUuid} AND ocpp_message_id = ${messageId} AND status = 'pending'
    `;
    if (updated.count === 0) return;

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('displayMessage.updated', stationUuid, siteId);
  });

  safeSubscribe('command.ClearDisplayMessage', async (event: DomainEvent) => {
    const request = event.payload.request as Record<string, unknown> | undefined;
    const messageId = request?.['id'];
    const response = event.payload.response as Record<string, unknown> | undefined;
    // Unknown or Rejected leaves the row as it is.
    if (typeof messageId !== 'number' || response?.['status'] !== 'Accepted') return;

    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    // cleared is terminal: rejected, expired and cleared rows stay as they are.
    const updated = await sql`
      UPDATE display_messages
      SET status = 'cleared', ocpp_response = ${sql.json(asJson(response))}, updated_at = now()
      WHERE station_id = ${stationUuid} AND ocpp_message_id = ${messageId}
        AND status IN ('pending', 'accepted')
    `;
    if (updated.count === 0) return;

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('displayMessage.updated', stationUuid, siteId);
  });

  // --- PnC Certificate Projections ---

  safeSubscribe('pnc.CsrSigned', async (event: DomainEvent) => {
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;

    const payload = event.payload;
    const { handleCsrSigned } = await import('../services/pki/certificate-projections.js');
    await handleCsrSigned(
      sql,
      event.aggregateId,
      stationUuid,
      {
        csrId: typeof payload.csrId === 'number' ? payload.csrId : null,
        requestId: typeof payload.requestId === 'number' ? payload.requestId : null,
        certificateChain: payload.certificateChain as string,
        certificateType: payload.certificateType as string,
        providerReference: payload.providerReference as string,
      },
      pubsub,
    );

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('certificate.signed', stationUuid, siteId);
  });

  safeSubscribe('localController.CertificateRequested', async (event: DomainEvent) => {
    const csrId = event.payload.csrId;
    if (typeof csrId !== 'number') return;
    const { autoSignLcCertificate } = await import('../services/pki/lc-auto-sign.js');
    const outcome = await autoSignLcCertificate(sql, pubsub, csrId);
    if (outcome !== 'signed') return;
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('certificate.signed', stationUuid, siteId);
  });

  safeSubscribe('certificate.ChargerRequested', async (event: DomainEvent) => {
    const { csrId, securityProfile, clientCertificateId } = event.payload;
    if (typeof csrId !== 'number' || typeof securityProfile !== 'number') return;
    const { autoSignChargerCertificate } = await import('../services/pki/charger-auto-sign.js');
    const outcome = await autoSignChargerCertificate(sql, pubsub, csrId, {
      securityProfile,
      clientCertificateId: typeof clientCertificateId === 'number' ? clientCertificateId : null,
    });
    if (outcome !== 'signed') return;
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('certificate.signed', stationUuid, siteId);
  });

  safeSubscribe('pnc.CertificateSignedResult', async (event: DomainEvent) => {
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;

    const payload = event.payload;
    const { recordCertificateSignedAnswer } =
      await import('../services/pki/station-certificate-signing.js');
    await recordCertificateSignedAnswer(
      sql,
      stationUuid,
      payload.certificateChain as string,
      payload.certificateType as string,
      { status: payload.status as string, reason: (payload.reason as string | undefined) ?? null },
    );

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('certificate.signed', stationUuid, siteId);
  });

  safeSubscribe('pnc.InstallCertificateResult', async (event: DomainEvent) => {
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;

    const payload = event.payload;
    const { handleInstallCertificateResult } =
      await import('../services/pki/certificate-projections.js');
    await handleInstallCertificateResult(
      sql,
      stationUuid,
      payload.certificate as string,
      payload.certificateType as string,
      payload.status as string,
    );

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('certificate.signed', stationUuid, siteId);
  });

  const installedCertificatesChanged = async (stationUuid: string): Promise<void> => {
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('certificate.signed', stationUuid, siteId);
  };

  safeSubscribe('command.GetInstalledCertificateIds', async (event: DomainEvent) => {
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;
    const { recordInstalledCertificates } =
      await import('../services/pki/installed-certificates.js');
    await recordInstalledCertificates(
      sql,
      stationUuid,
      event.payload.request as Record<string, unknown>,
      event.payload.response as Record<string, unknown>,
      event.payload.askedAt as string | null,
    );
    await installedCertificatesChanged(stationUuid);
  });

  safeSubscribe('command.DeleteCertificate', async (event: DomainEvent) => {
    const stationUuid = await lookups.getStationUuid(event);
    if (stationUuid == null) return;
    const { recordDeletedCertificate } = await import('../services/pki/installed-certificates.js');
    await recordDeletedCertificate(
      sql,
      stationUuid,
      event.payload.request as Record<string, unknown>,
      event.payload.response as Record<string, unknown>,
      event.payload.askedAt as string | null,
    );
    await installedCertificatesChanged(stationUuid);
  });

  // --- Notification dispatch ---

  // Every OCPP event the CSMS lists. Each sends only when an operator enabled it
  // (an ocpp_event_settings row); the dispatcher checks that in its cached settings.
  // Retried on a lost connection: each recipient's send and notifications row
  // are `once` steps, so a rerun sends nothing twice.
  for (const eventType of OCPP_NOTIFICATION_EVENT_TYPES) {
    safeSubscribe(
      eventType,
      async (event: DomainEvent, attempt: ProjectionAttempt) => {
        // A status taken from a NotifyEvent already notifies as ocpp.NotifyEvent.
        if (event.payload.source === 'NotifyEvent') return;
        if (eventType === 'station.Disconnected') {
          // A member that went offline with its Local Controller is part of the controller's alert.
          await localControllerOffline.stationDisconnected(
            event,
            () => lookups.resolveStationUuid(event.aggregateId),
            (deferred) => dispatchOcppNotification(sql, event, deferred ? undefined : attempt),
          );
          return;
        }
        await dispatchOcppNotification(sql, event, attempt);
      },
      { retryOnConnectionError: true },
    );
  }

  // ---- OCPP Operational Data Projections ----

  safeSubscribe('ocpp.NotifyEvent', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const generatedAt = payload.generatedAt as string;
    const seqNo = (payload.seqNo as number | undefined) ?? 0;
    const tbc = (payload.tbc as boolean | undefined) ?? false;
    const eventData = (payload.eventData ?? []) as Array<Record<string, unknown>>;

    const inserted = await sql`
      INSERT INTO station_events (station_id, generated_at, seq_no, tbc, event_data)
      VALUES (${stationUuid}, ${generatedAt}, ${seqNo}, ${tbc}, ${sql.json(asJson(eventData))})
      RETURNING id
    `;
    const stationEventId = inserted[0]?.id as number | undefined;

    // Alerting: check for alerting/critical events
    for (const item of eventData) {
      // A cleared item reports the return to normal: it opens no alert and
      // leaves the open one unacknowledged (acknowledging is the operator's).
      if (item.cleared === true) continue;
      const trigger = (item.trigger as string | undefined) ?? '';
      const severity = (item.severity as number | undefined) ?? 9;
      const component = item.component as Record<string, unknown> | undefined;
      const variable = item.variable as Record<string, unknown> | undefined;
      const componentName = (component?.name as string | undefined) ?? '';
      const variableName = (variable?.name as string | undefined) ?? '';
      const actualValue = (item.actualValue as string | undefined) ?? null;
      const techInfo = (item.techInfo as string | undefined) ?? null;

      // Fire alert for Alerting trigger or severity 0-2 (Danger/Emergency/Safety)
      if (trigger === 'Alerting' || severity <= 2) {
        try {
          // Check if a matching rule exists
          const rules = await sql`
            SELECT id, min_severity FROM event_alert_rules
            WHERE is_enabled = true
              AND component = ${componentName}
              AND variable = ${variableName}
              AND min_severity >= ${severity}
            LIMIT 1
          `;
          const ruleId = (rules[0]?.id as number | undefined) ?? null;

          // Insert alert if rule matched OR severity is critical (0-1)
          if (ruleId != null || severity <= 1) {
            await sql`
              INSERT INTO event_alerts (station_id, station_event_id, rule_id, component, variable, severity, trigger, actual_value, tech_info)
              VALUES (${stationUuid}, ${stationEventId ?? null}, ${ruleId}, ${componentName}, ${variableName}, ${severity}, ${trigger}, ${actualValue}, ${techInfo})
            `;
          }
        } catch (err) {
          logger.debug(
            { err, stationUuid, componentName, variableName },
            'Event alert rule evaluation failed; continuing event persistence',
          );
        }
      }
    }

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.event', stationUuid, siteId);
  });

  safeSubscribe('ocpp.NotifyMonitoringReport', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const requestId = payload.requestId as number;
    const seqNo = (payload.seqNo as number | undefined) ?? 0;
    const generatedAt = payload.generatedAt as string;
    const tbc = (payload.tbc as boolean | undefined) ?? false;
    const monitor = payload.monitor ?? null;

    await sql`
      INSERT INTO monitoring_reports (station_id, request_id, seq_no, generated_at, tbc, monitor)
      VALUES (${stationUuid}, ${requestId}, ${seqNo}, ${generatedAt}, ${tbc}, ${monitor != null ? sql.json(asJson(monitor)) : null})
    `;
    // A low signal read: the monitor ids the station holds.
    await recordLowSignalMonitorReport({ id: stationUuid, stationId: event.aggregateId }, payload, {
      pubsub,
      log: logger,
    });
  });

  // The rows the answer to GetChargingProfiles removed, by station, until its report is complete:
  // the report comes after the answer and gives a profile the station still holds its first time.
  const removedProfileRows = new Map<
    string,
    { requestId: number; rows: Promise<RemovedProfileRow[]> }
  >();
  // The rows a clear removed, by station, until the next answer to GetChargingProfiles: one row holds
  // all profiles of an EVSE, so a clear also removes the copy of a profile the station keeps.
  const clearedProfileRows = new Map<string, RemovedProfileRow[]>();

  safeSubscribe('ocpp.ReportChargingProfiles', async (event: DomainEvent) => {
    const answered = removedProfileRows.get(event.aggregateId);
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const evseId = (payload.evseId as number | undefined) ?? null;
    const requestId = (payload.requestId as number | undefined) ?? null;
    const chargingLimitSource = (payload.chargingLimitSource as string | undefined) ?? null;
    const tbc = (payload.tbc as boolean | undefined) ?? false;
    const chargingProfile = payload.chargingProfile ?? [];
    const reportedNow = sql.json(asJson(Array.isArray(chargingProfile) ? chargingProfile : []));

    // GetChargingProfiles can produce multiple ReportChargingProfiles
    // messages, each carrying one or more profiles. The first message of a
    // new request supersedes the prior report; subsequent messages of the
    // same request must accumulate. Filter the delete by requestId so we
    // only purge rows from PRIOR refresh cycles, not the current one.
    // A row that holds a profile the station still holds unchanged gives it its time.
    const replaced = await sql<Array<{ created_at: string; same: boolean }>>`
      DELETE FROM charging_profiles
      WHERE station_id = ${stationUuid} AND source = 'station_reported'
        AND COALESCE(evse_id, -1) = COALESCE(${evseId}::int, -1)
        AND COALESCE(request_id, -1) <> COALESCE(${requestId}::int, -1)
      RETURNING created_at::text AS created_at,
        EXISTS (
          SELECT 1 FROM jsonb_array_elements(${reportedNow}) AS reported(profile)
          WHERE charging_profiles.profile_data @> jsonb_build_array(reported.profile)
        ) AS same
    `;
    const removed =
      answered != null && answered.requestId === requestId
        ? (await answered.rows).filter((row) => row.evse_id === evseId)
        : [];
    if (!tbc && removedProfileRows.get(event.aggregateId) === answered) {
      removedProfileRows.delete(event.aggregateId);
    }
    const known =
      removed.length === 0
        ? []
        : await sql<Array<{ created_at: string }>>`
            SELECT created_at
            FROM jsonb_to_recordset(${sql.json(asJson(removed))})
              AS removed(created_at text, profile_data jsonb)
            WHERE EXISTS (
              SELECT 1 FROM jsonb_array_elements(${reportedNow}) AS reported(profile)
              WHERE removed.profile_data @> jsonb_build_array(reported.profile)
            )
          `;
    const createdAt = [...replaced.filter((row) => row.same), ...known]
      .map((row) => row.created_at)
      .sort()[0];
    await sql`
      INSERT INTO charging_profiles (station_id, source, evse_id, request_id, charging_limit_source, tbc, profile_data, reported_at, created_at)
      VALUES (${stationUuid}, 'station_reported', ${evseId}, ${requestId}, ${chargingLimitSource}, ${tbc}, ${sql.json(asJson(chargingProfile))}, now(), COALESCE(${createdAt ?? null}::timestamptz, now()))
    `;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.chargingProfiles', stationUuid, siteId);
  });

  // A charging limit a station reports from an external system (K11, K27):
  // stored as a station_reported row of one entry, marked
  // `notifiedChargingLimit`, one per station, EVSE and limit source (the
  // newest replaces the older). `isLocalGeneration = true` (2.1) is local
  // generation the station may draw on top of its load management limit
  // (K27.FR.05), so the entry's purpose is LocalGeneration; load management
  // reserves it as a fixed load. Else the entry is a
  // ChargingStationExternalConstraints limit. A GetChargingProfiles report of
  // the same EVSE replaces it (the report holds the LocalGeneration profile
  // too, K27.FR.02), ClearedChargingLimit removes it.
  safeSubscribe('ocpp.NotifyChargingLimit', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const chargingLimit = payload.chargingLimit as Record<string, unknown> | undefined;
    const chargingLimitSource =
      typeof chargingLimit?.chargingLimitSource === 'string'
        ? chargingLimit.chargingLimitSource
        : null;
    if (chargingLimit == null || chargingLimitSource == null) return;
    const evseId = (payload.evseId as number | undefined) ?? null;
    const isLocalGeneration = chargingLimit.isLocalGeneration === true;
    const entry = {
      chargingProfilePurpose: isLocalGeneration
        ? 'LocalGeneration'
        : 'ChargingStationExternalConstraints',
      notifiedChargingLimit: true,
      notifiedAt: (event.occurredAt ?? new Date()).toISOString(),
      chargingLimit: {
        chargingLimitSource,
        isLocalGeneration,
        ...(typeof chargingLimit.isGridCritical === 'boolean'
          ? { isGridCritical: chargingLimit.isGridCritical }
          : {}),
      },
      chargingSchedule: Array.isArray(payload.chargingSchedule) ? payload.chargingSchedule : [],
    };

    await sql`
      DELETE FROM charging_profiles
      WHERE station_id = ${stationUuid} AND source = 'station_reported'
        AND COALESCE(evse_id, -1) = COALESCE(${evseId}::int, -1)
        AND charging_limit_source = ${chargingLimitSource}
        AND profile_data @> '[{"notifiedChargingLimit": true}]'::jsonb
    `;
    await sql`
      INSERT INTO charging_profiles (station_id, source, evse_id, charging_limit_source, tbc, profile_data, reported_at)
      VALUES (${stationUuid}, 'station_reported', ${evseId}, ${chargingLimitSource}, false, ${sql.json(asJson([entry]))}, now())
    `;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.chargingProfiles', stationUuid, siteId);
  });

  // The external limit of a source ended (K12): its stored notified limits go,
  // for the EVSE named, or for the whole station without one.
  safeSubscribe('ocpp.ClearedChargingLimit', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const chargingLimitSource =
      typeof payload.chargingLimitSource === 'string' ? payload.chargingLimitSource : null;
    if (chargingLimitSource == null) return;
    const evseId = (payload.evseId as number | undefined) ?? null;

    await sql`
      DELETE FROM charging_profiles
      WHERE station_id = ${stationUuid} AND source = 'station_reported'
        AND charging_limit_source = ${chargingLimitSource}
        AND profile_data @> '[{"notifiedChargingLimit": true}]'::jsonb
        AND (${evseId}::int IS NULL OR COALESCE(evse_id, -1) = ${evseId}::int)
    `;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.chargingProfiles', stationUuid, siteId);
  });

  safeSubscribe('ocpp.NotifyReport', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const reportData = payload.reportData as Array<Record<string, unknown>> | undefined;
    // Each part is stored on its own; the last part completes an inventory
    // report, also when it carries no data.
    await recordInventoryReportPart(sql, stationUuid, payload.requestId, payload.tbc);
    try {
      if (reportData == null || reportData.length === 0) return;

      // A station that is not a registered Local Controller reporting a
      // LocalController component (plan 8.1): flagged, so its next
      // BootNotification is Rejected, and shown to the operator.
      if (reportsLocalController(reportData)) {
        const flagged = await flagUnregisteredLocalController(sql, stationUuid);
        if (flagged) {
          logger.warn(
            { stationId: event.aggregateId },
            'A station that is not a registered Local Controller reported a LocalController component; its boots are rejected',
          );
          const siteId = await lookups.resolveSiteId(stationUuid);
          await notify.notifyChange('station.status', stationUuid, siteId);
          await notifyLocalControllerOperators(
            LOCAL_CONTROLLER_UNREGISTERED_EVENT,
            stationUuid,
            {},
            logger,
            ALL_TEMPLATES_DIRS,
          );
        }
      }

      for (const entry of reportData) {
        const component = entry.component as Record<string, unknown> | undefined;
        if (component == null) continue;
        const componentName = (component.name as string | undefined) ?? '';
        const componentInstance = (component.instance as string | undefined) ?? null;
        const evse = component.evse as Record<string, unknown> | undefined;
        const evseId = evse != null ? ((evse.id as number | undefined) ?? null) : null;
        const connectorId =
          evse != null ? ((evse.connectorId as number | undefined) ?? null) : null;

        const variable = entry.variable as Record<string, unknown> | undefined;
        if (variable == null) continue;
        const variableName = (variable.name as string | undefined) ?? '';
        const variableInstance = (variable.instance as string | undefined) ?? null;

        const variableAttribute = entry.variableAttribute as
          | Array<Record<string, unknown>>
          | undefined;
        if (variableAttribute == null) continue;
        const characteristics = reportedCharacteristics(entry.variableCharacteristics);

        for (const attr of variableAttribute) {
          const attrType = (attr.type as string | undefined) ?? 'Actual';
          const value =
            typeof attr.value === 'string' ||
            typeof attr.value === 'number' ||
            typeof attr.value === 'boolean'
              ? String(attr.value)
              : null;

          await upsertStationConfiguration(sql, {
            stationUuid,
            component: componentName,
            componentInstance,
            evseId,
            connectorId,
            variable: variableName,
            variableInstance,
            value,
            attributeType: attrType,
            source: 'NotifyReport',
            ...(characteristics != null ? { characteristics } : {}),
          });

          // Spec-defined path for learning a connector's plug shape: the
          // Connector component reports a ConnectorType variable. OCPP 2.1
          // ConnectorType enum values are prefixed (cCCS2, cType2, etc.); map
          // the common ones to the canonical UI labels and keep vendor
          // strings as-is so the operator can still distinguish them.
          //
          // The UPDATE is guarded on `connector_type = 'Unknown'` so we never
          // clobber an operator-picked value on subsequent boots. Once the
          // operator edits the connector to a concrete type (or accepts an
          // earlier auto-fill), later reboots no longer touch it.
          if (
            attrType === 'Actual' &&
            value != null &&
            componentName === 'Connector' &&
            variableName === 'ConnectorType' &&
            evseId != null &&
            connectorId != null
          ) {
            const canonical = mapOcppConnectorType(value);
            await sql`
            UPDATE connectors
            SET connector_type = ${canonical}, updated_at = now()
            FROM evses
            WHERE connectors.evse_id = evses.id
              AND evses.station_id = ${stationUuid}
              AND evses.evse_id = ${evseId}
              AND connectors.connector_id = ${connectorId}
              AND connectors.connector_type = 'Unknown'
          `;
          }
        }

        // The EVSE's rated power is EVSE.Power variableCharacteristics.maxLimit
        // (required by the 2.1 device model; the Actual value is instantaneous
        // power). It fills an auto-created connector's empty max power so load
        // management can cap it, and never replaces an operator's value.
        if (componentName === 'EVSE' && variableName === 'Power' && evseId != null) {
          const characteristics = entry.variableCharacteristics as
            | Record<string, unknown>
            | undefined;
          const maxLimit = Number(characteristics?.maxLimit);
          if (Number.isFinite(maxLimit) && maxLimit > 0) {
            const maxKw = characteristics?.unit === 'kW' ? maxLimit : maxLimit / 1000;
            await sql`
            UPDATE connectors
            SET max_power_kw = ${String(maxKw)}, updated_at = now()
            FROM evses
            WHERE connectors.evse_id = evses.id
              AND evses.station_id = ${stationUuid}
              AND evses.evse_id = ${evseId}
              AND connectors.max_power_kw IS NULL
          `;
          }
        }
      }
    } finally {
      // The station Configurations tab, once per report: on its last part.
      if (payload.tbc !== true) {
        await notifyStationTab('station.configurations', stationUuid);
      }
    }
  });

  safeSubscribe('ocpp.NotifyCustomerInformation', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const requestId = payload.requestId as number;
    const seqNo = (payload.seqNo as number | undefined) ?? 0;
    const generatedAt = (payload.generatedAt as string | undefined) ?? new Date().toISOString();
    const tbc = (payload.tbc as boolean | undefined) ?? false;
    const data = (payload.data as string | undefined) ?? '';

    await sql`
      INSERT INTO customer_information_reports (station_id, request_id, seq_no, generated_at, tbc, data)
      VALUES (${stationUuid}, ${requestId}, ${seqNo}, ${generatedAt}, ${tbc}, ${data})
    `;
  });

  safeSubscribe('ocpp.LogStatusNotification', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const status = (payload.status as string | undefined) ?? '';
    const requestId = (payload.requestId as number | undefined) ?? null;
    const statusInfo = payload.statusInfo != null ? sql.json(asJson(payload.statusInfo)) : null;

    if (requestId != null) {
      const updated = await sql`
        UPDATE log_uploads
        SET status = ${status}, status_info = ${statusInfo}, last_status_at = now(), updated_at = now()
        WHERE station_id = ${stationUuid} AND request_id = ${requestId}
      `;
      if (updated.count === 0) {
        await sql`
          INSERT INTO log_uploads (station_id, request_id, status, status_info, last_status_at)
          VALUES (${stationUuid}, ${requestId}, ${status}, ${statusInfo}, now())
        `;
      }
    } else {
      // No requestId: insert new row
      await sql`
        INSERT INTO log_uploads (station_id, status, status_info, last_status_at)
        VALUES (${stationUuid}, ${status}, ${statusInfo}, now())
      `;
    }
  });

  // ---- 1.6 DiagnosticsStatusNotification ----

  safeSubscribe('ocpp.DiagnosticsStatus', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const rawStatus = (payload.status as string | undefined) ?? '';

    // Map 1.6 status values to log_upload_status enum
    const STATUS_MAP: Record<string, string> = {
      Idle: 'Idle',
      Uploaded: 'Uploaded',
      UploadFailed: 'UploadFailed',
      Uploading: 'Uploading',
    };
    const status = STATUS_MAP[rawStatus] ?? rawStatus;

    // Update the most recent GetDiagnostics row of this station (1.6 has no requestId)
    // while its upload is open: a finished upload keeps its status (P5), and a status
    // that arrives before the command row (the station reports right after its answer)
    // starts a row the command.GetDiagnostics projection then completes.
    const updated = await sql`
      UPDATE log_uploads
      SET status = ${status}, last_status_at = now(), updated_at = now()
      WHERE id = (
        SELECT id FROM log_uploads
        WHERE station_id = ${stationUuid} AND request_id IS NULL
        ORDER BY created_at DESC LIMIT 1
      )
      AND (status IS NULL OR status NOT IN ('Uploaded', 'UploadFailed'))
    `;

    if (updated.count === 0) {
      await sql`
        INSERT INTO log_uploads (station_id, log_type, status, last_status_at)
        VALUES (${stationUuid}, 'DiagnosticsLog', ${status}, now())
      `;
    }
  });

  // ---- Command Tracking Projections ----

  // Asks the worker to compute the station's site again soon (debounced per
  // site). Fail-open: the periodic cycle still runs every 10 seconds.
  // Not awaited: a site whose row is held must not hold up its messages.
  function recomputeLoadManagement(stationOcppId: string, trigger: string): void {
    siteRows.requestRecompute(stationOcppId, trigger);
  }

  // The next cycle of the station's site sends its limits again at once.
  async function markLimitsForResend(
    stationOcppId: string,
    after: 'boot' | 'reconnect',
  ): Promise<void> {
    try {
      await siteRows.markForResend(stationOcppId);
    } catch (err) {
      // fail-open: the cycle sends the limit again at the refresh interval.
      logger.warn(
        { err, stationId: stationOcppId, after },
        'Marking load management for a resend failed',
      );
    }
  }

  // The station's reply on the allocation log entry of the command (fail-open:
  // the entry then shows no reply).
  async function recordAllocationReply(
    event: DomainEvent,
    stationUuid: string,
    reply: LoadAllocationReply,
  ): Promise<void> {
    const commandId = event.payload.commandId;
    if (typeof commandId !== 'string' || commandId === '') return;
    try {
      await recordAllocationEntryReply(sql, stationUuid, commandId, reply);
    } catch (err) {
      logger.warn(
        { err, stationId: event.aggregateId, commandId },
        'Recording the reply on the load allocation log failed',
      );
    }
  }

  // The station's answer to its load management profile (the profile the
  // load management cycle sends: the API refuses it from every other path).
  // Fail-open: the cycle keeps sending, and the stored copy is written.

  // Moves the limit record of the station or of the TxProfile's transaction
  // (`SiteRowQueue.applyLimitEvent`). Fail-open: the next cycle sends again.
  // The reading requests of accepted EVSE limits (D6, D9): at most two per EVSE and
  // send, the second one after a wait, cancelled when the station disconnects. A
  // station that refuses one is asked nothing more until it connects again.
  const followReadingDeps = {
    sql,
    pubsub,
    logger,
    ledger: createFollowReadingLedger(),
    retries: createFollowReadingRetries(),
    refusals: createFollowReadingRefusals(),
  };

  // A session with no bound yet (D6) or a cut not yet followed (D9) waits for a
  // reading after this acceptance: ask for it now instead of at the meter interval.
  async function askForFollowReading(
    event: DomainEvent,
    stationUuid: string,
    target: EvseLimitTarget,
  ): Promise<void> {
    const commandId = eventCommandId(event);
    if (commandId == null) return;
    await requestFollowReading(
      followReadingDeps,
      { stationUuid, stationOcppId: event.aggregateId },
      target,
      commandId,
    );
  }

  async function applyLimitEvent(
    event: DomainEvent,
    stationUuid: string,
    limitEvent: StationLimitEvent,
    message: string,
  ): Promise<boolean> {
    try {
      return await siteRows.applyLimitEvent(stationUuid, limitEvent);
    } catch (err) {
      logger.warn({ err, stationId: event.aggregateId }, message);
      return false;
    }
  }

  function eventCommandId(event: DomainEvent): string | null {
    const commandId = event.payload.commandId;
    return typeof commandId === 'string' && commandId !== '' ? commandId : null;
  }

  // A limit the station never decided on (send failure, offline, no answer):
  // its record is lost at the higher of what it held and what was sent.
  async function recordLoadManagementSendLost(
    event: DomainEvent,
    stationUuid: string,
  ): Promise<boolean> {
    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const profile = request.chargingProfile ?? request.csChargingProfiles;
    const commandId = eventCommandId(event);
    if (commandId == null) return false;
    const transactionId = evseLimitTransactionId(event);
    const credit = isLoadManagementCreditProfile(profile);
    const evseDefault = evseDefaultNumber(event);
    if (
      transactionId == null &&
      evseDefault == null &&
      !credit &&
      !isLoadManagementProfile(profile)
    ) {
      return false;
    }
    const changed = await applyLimitEvent(
      event,
      stationUuid,
      {
        type: 'notSent',
        commandId,
        transactionId,
        credit,
        ...(evseDefault != null ? { evseDefault } : {}),
        // A timed-out send backs off like a refusal (I9).
        ...(event.payload.timedOut === true ? { timedOut: true } : {}),
      },
      'Recording the lost load management limit failed',
    );
    if (changed) {
      logger.warn(
        { stationId: event.aggregateId, error: event.payload.error },
        'Load management limit not confirmed by the station, counted at what it may hold',
      );
    }
    return changed;
  }

  // The reply moves its record first; an accepted one also records the rate unit
  // the station proved, so its next limits keep that unit.
  async function recordLoadManagementReply(
    event: DomainEvent,
    stationUuid: string,
    accepted: boolean,
  ): Promise<void> {
    await applyLoadManagementReply(event, stationUuid, accepted);
    if (!accepted) return;
    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const profile = request.chargingProfile ?? request.csChargingProfiles;
    if (
      evseLimitTransactionId(event) == null &&
      evseDefaultNumber(event) == null &&
      !isLoadManagementProfile(profile)
    ) {
      return;
    }
    const acceptedUnit = profileRateUnit(profile);
    if (acceptedUnit == null) return;
    try {
      await recordStationRateUnit(sql, stationUuid, acceptedUnit);
    } catch (err: unknown) {
      logger.warn(
        { err, stationId: event.aggregateId },
        'Recording the rate unit a station accepted failed, its next limit unit is unchanged',
      );
    }
  }

  async function applyLoadManagementReply(
    event: DomainEvent,
    stationUuid: string,
    accepted: boolean,
  ): Promise<void> {
    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const profile = request.chargingProfile ?? request.csChargingProfiles;
    const transactionId = evseLimitTransactionId(event);
    const evseDefault = evseDefaultNumber(event);
    if (transactionId != null) {
      const reasonCode = (
        event.payload.response as { statusInfo?: { reasonCode?: unknown } } | undefined
      )?.statusInfo?.reasonCode;
      await applyLimitEvent(
        event,
        stationUuid,
        !accepted && reasonCode === 'TxNotFound'
          ? { type: 'evseGone', transactionId }
          : {
              type: 'evseReply',
              accepted,
              commandId: eventCommandId(event),
              transactionId,
            },
        'Recording the reply to the per-EVSE limit failed',
      );
      if (accepted) await askForFollowReading(event, stationUuid, { transactionId });
      return;
    }
    if (evseDefault != null) {
      await applyLimitEvent(
        event,
        stationUuid,
        {
          type: 'defaultReply',
          accepted,
          commandId: eventCommandId(event),
          evseNumber: evseDefault,
        },
        'Recording the reply to the EVSE default limit failed',
      );
      if (accepted) await askForFollowReading(event, stationUuid, { evseNumber: evseDefault });
      return;
    }
    if (isLoadManagementCreditProfile(profile)) {
      await applyLimitEvent(
        event,
        stationUuid,
        { type: 'creditReply', accepted, commandId: eventCommandId(event) },
        'Recording the reply to the credit profile failed',
      );
      return;
    }
    if (!isLoadManagementProfile(profile)) return;
    const unit = profileRateUnit(profile);
    if (unit == null) return;
    const changed = await applyLimitEvent(
      event,
      stationUuid,
      { type: 'reply', accepted, commandId: eventCommandId(event), unit },
      'Recording the reply to the load management limit failed',
    );
    if (!accepted && changed) {
      logger.warn(
        { stationId: event.aggregateId, unit, response: event.payload.response },
        'Station did not accept its load management limit, treating it as a fixed load',
      );
    }
  }

  // The transaction of a per-EVSE limit (a TxProfile at the load management
  // stack level), or null.
  function evseLimitTransactionId(event: DomainEvent): string | null {
    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const raw = request.chargingProfile ?? request.csChargingProfiles;
    if (raw == null || typeof raw !== 'object') return null;
    const profile = raw as Record<string, unknown>;
    if (
      profile['chargingProfilePurpose'] !== 'TxProfile' ||
      profile['stackLevel'] !== LOAD_MANAGEMENT_STACK_LEVEL
    ) {
      return null;
    }
    const rawTransaction = profile['transactionId'];
    const transactionId =
      typeof rawTransaction === 'string'
        ? rawTransaction
        : typeof rawTransaction === 'number'
          ? String(rawTransaction)
          : null;
    return transactionId == null || transactionId === '' ? null : transactionId;
  }

  // The EVSE of a TxDefaultProfile at the load management stack level (a unit
  // box default); the record writer matches it by EVSE and command id.
  function evseDefaultNumber(event: DomainEvent): number | null {
    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const raw = request.chargingProfile ?? request.csChargingProfiles;
    if (raw == null || typeof raw !== 'object') return null;
    const profile = raw as Record<string, unknown>;
    // Load management sends defaults at stack level 1, or 0 for a station on
    // EVSE defaults at level 0; its ids are above the station limit id.
    const id = profile['id'] ?? profile['chargingProfileId'];
    if (
      profile['chargingProfilePurpose'] !== 'TxDefaultProfile' ||
      (profile['stackLevel'] !== LOAD_MANAGEMENT_STACK_LEVEL && profile['stackLevel'] !== 0) ||
      typeof id !== 'number' ||
      id <= LOAD_MANAGEMENT_PROFILE_ID
    ) {
      return null;
    }
    const evse = request.evseId ?? request.connectorId;
    return typeof evse === 'number' && Number.isInteger(evse) && evse >= 1 ? evse : null;
  }

  // True when the request's TxProfile names a phase for the car (phaseToUse).
  function evseLimitNamesPhase(event: DomainEvent): boolean {
    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const raw = request.chargingProfile ?? request.csChargingProfiles;
    if (raw == null || typeof raw !== 'object') return false;
    const schedules = (raw as Record<string, unknown>)['chargingSchedule'];
    const list = Array.isArray(schedules) ? (schedules as unknown[]) : [schedules];
    return list.some((schedule) => {
      const periods =
        schedule != null && typeof schedule === 'object'
          ? (schedule as Record<string, unknown>)['chargingSchedulePeriod']
          : null;
      return (
        Array.isArray(periods) &&
        periods.some(
          (p) =>
            p != null &&
            typeof p === 'object' &&
            typeof (p as Record<string, unknown>)['phaseToUse'] === 'number',
        )
      );
    });
  }

  async function recordEvseLimitRefusal(event: DomainEvent, stationUuid: string): Promise<void> {
    const transactionId = evseLimitTransactionId(event);
    if (transactionId == null) return;
    try {
      // A refused phase choice: the session keeps the phase it charges on and
      // gets its limit again without one. The refused EVSE record itself backs
      // off like every refusal (R6, `recordLoadManagementReply`).
      if (
        evseLimitNamesPhase(event) &&
        (await siteRows.run(event.aggregateId, (tx) =>
          recordPhaseToUseRefused(tx, stationUuid, transactionId),
        ))
      ) {
        logger.warn(
          { stationId: event.aggregateId, transactionId },
          'Station refused the phase chosen for a single-phase car, keeping its own phase',
        );
      }
    } catch (err) {
      logger.warn(
        { err, stationId: event.aggregateId },
        'Recording the refusal of the per-EVSE limit failed',
      );
    }
  }

  safeSubscribe('command.SetChargingProfile', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    // The command listener publishes this event with the station's response
    // included. Only persist (and dedupe) when the station Accepted the profile;
    // otherwise the on-station state is unchanged and we'd be lying about it.
    const response = event.payload.response as { status?: string } | undefined;
    const accepted = response?.status === 'Accepted';
    // Replaced by a newer limit for the same target before it was sent: the
    // record belongs to the newer send, so nothing here moves it.
    if (event.payload.replaced === true) {
      await recordAllocationReply(event, stationUuid, 'not_sent');
      return;
    }
    // No answer, or a send failure: the station never decided on the profile.
    if (event.payload.notSent === true) {
      await recordAllocationReply(event, stationUuid, 'not_sent');
      await recordLoadManagementSendLost(event, stationUuid);
      return;
    }
    if (!accepted) {
      // A rejected load management limit (or an error reply, published with
      // `error`) makes the station a fixed load until it accepts one. It asks
      // for no recompute: the refused profile waits for its backoff.
      await recordAllocationReply(event, stationUuid, 'rejected');
      await recordLoadManagementReply(event, stationUuid, false);
      await recordEvseLimitRefusal(event, stationUuid);
      return;
    }

    // The request is the 2.1 payload (evseId, chargingProfile.id) unless it was
    // sent in native 1.6 form through the 1.6 command route (connectorId,
    // csChargingProfiles.chargingProfileId).
    const request = event.payload.request as Record<string, unknown>;
    const evseId =
      (request.evseId as number | undefined) ?? (request.connectorId as number | undefined) ?? null;
    const csProfile = (request.csChargingProfiles ?? request.chargingProfile ?? null) as Record<
      string,
      unknown
    > | null;

    // OCPP profile.id is the per-station unique key. Re-pushing a profile with
    // the same id replaces the on-station profile, so mirror that semantics in
    // the DB by deleting any prior csms_set row with the same id first.
    const rawProfileId = csProfile?.['id'] ?? csProfile?.['chargingProfileId'];
    const profileIdValue =
      typeof rawProfileId === 'number' && Number.isInteger(rawProfileId) ? rawProfileId : null;
    if (profileIdValue != null) {
      await sql`
        DELETE FROM charging_profiles
        WHERE station_id = ${stationUuid}
          AND source = 'csms_set'
          AND COALESCE(profile_data ->> 'id', profile_data ->> 'chargingProfileId') ~ '^-?[0-9]+$'
          AND COALESCE(profile_data ->> 'id', profile_data ->> 'chargingProfileId')::int = ${profileIdValue}
      `;
    }

    await sql`
      INSERT INTO charging_profiles (station_id, source, evse_id, profile_data, sent_at)
      VALUES (${stationUuid}, 'csms_set', ${evseId}, ${sql.json(asJson(csProfile))}, now())
    `;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.chargingProfiles', stationUuid, siteId);
    await recordAllocationReply(event, stationUuid, 'accepted');
    await recordLoadManagementReply(event, stationUuid, true);
  });

  // The only writer that removes stored profiles after a clear: an Accepted
  // ClearChargingProfile removed the matching profiles from the station, so
  // their copies of this station go (Unknown: nothing matched, nothing goes).
  safeSubscribe('command.ClearChargingProfile', async (event: DomainEvent) => {
    const response = (event.payload.response ?? {}) as { status?: string };
    // The clear load management sent for a credit profile of no known bound or
    // a retired default: Accepted or Unknown means the station holds none,
    // anything else keeps it and starts a backoff. Only the record waiting on
    // this command changes: a clear by that profile id removes no other limit.
    const commandId = eventCommandId(event);
    let ownCreditClear = false;
    if (commandId != null) {
      const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
      if (stationUuid == null) return;
      const resolved = response.status === 'Accepted' || response.status === 'Unknown';
      const notSent = event.payload.notSent === true;
      ownCreditClear = await applyLimitEvent(
        event,
        stationUuid,
        { type: 'creditClearReply', resolved, commandId, ...(notSent ? { notSent } : {}) },
        'Recording the credit profile clear reply failed',
      );
      if (ownCreditClear && !resolved) return;
    }
    if (response.status !== 'Accepted') return;
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const criteria = chargingProfileClearCriteria(request);
    const filter = chargingProfileClearFilter(criteria);
    // A clear by id matches only the station's own load management and credit
    // profile ids, never an EVSE limit TxProfile id. Read before the
    // delete; when the read fails, any id from the load management id up counts.
    let stationProfileId = LOAD_MANAGEMENT_PROFILE_ID;
    let profileIdUnknown = false;
    if (criteria.chargingProfileId != null) {
      try {
        const rows = await sql<{ value: string | null }[]>`
          SELECT value FROM station_configurations
          WHERE station_id = ${stationUuid}
            AND component = 'SmartChargingCtrlr'
            AND variable = 'MaxExternalConstraintsId'
            AND attribute_type = 'Actual'
            AND instance IS NULL AND variable_instance IS NULL
            AND evse_id IS NULL AND connector_id IS NULL
        `;
        stationProfileId = loadManagementProfileId(rows[0]?.value ?? null);
      } catch (err: unknown) {
        profileIdUnknown = true;
        logger.warn(
          { err, stationId: event.aggregateId },
          'Reading MaxExternalConstraintsId failed, a clear of any load management id counts',
        );
      }
    }
    const removed = await sql<Array<RemovedProfileRow & { source: string }>>`
      DELETE FROM charging_profiles
      WHERE station_id = ${stationUuid}
        AND jsonb_path_exists(profile_data, ${filter.path}::jsonpath, ${sql.json(asJson(filter.vars))})
        AND (${filter.evseId}::int IS NULL OR evse_id = ${filter.evseId}::int)
      RETURNING source, evse_id, profile_data, created_at::text AS created_at
    `;
    const reported = removed.filter((row) => row.source === 'station_reported');
    if (reported.length > 0) {
      const earlier = clearedProfileRows.get(event.aggregateId) ?? [];
      // Bounded: a station whose profiles nobody reads again gives no answer that empties it.
      clearedProfileRows.set(event.aggregateId, [...earlier, ...reported].slice(-100));
    }
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.chargingProfiles', stationUuid, siteId);
    if (ownCreditClear) return;

    // A clear that can match the load management profile (by its id, or by
    // criteria a station max profile at its stack level on EVSE 0 meets)
    // may have removed the limit: the next load management cycle sends it
    // again instead of waiting for the refresh interval.
    const mayRemoveLoadManagement =
      clearRemovesLoadManagementProfile(criteria, stationProfileId) ||
      (profileIdUnknown &&
        criteria.chargingProfileId != null &&
        criteria.chargingProfileId >= LOAD_MANAGEMENT_PROFILE_ID);
    if (mayRemoveLoadManagement) {
      // The station may hold no limit now: unknown, reserved until it accepts one.
      const changed = await applyLimitEvent(
        event,
        stationUuid,
        { type: 'cleared' },
        'Marking load management for a resend after a clear failed',
      );
      if (changed) recomputeLoadManagement(event.aggregateId, 'limit_cleared');
    }
    // A clear that can match a unit box default: that default may be gone.
    const defaults = profileIdUnknown
      ? criteria.chargingProfileId != null &&
        criteria.chargingProfileId > LOAD_MANAGEMENT_PROFILE_ID
        ? 'all'
        : clearRemovesDefaultProfiles(criteria, stationProfileId)
      : clearRemovesDefaultProfiles(criteria, stationProfileId);
    if (defaults === 'all' || defaults.length > 0) {
      const changed = await applyLimitEvent(
        event,
        stationUuid,
        { type: 'defaultsCleared', evseNumbers: defaults },
        'Marking load management for a resend after a default clear failed',
      );
      if (changed) recomputeLoadManagement(event.aggregateId, 'limit_cleared');
    }
  });

  // A GetChargingProfiles answer tells which stored station_reported rows are
  // stale. Only a request without profile criteria (all profiles, or all of one
  // EVSE) says anything about the profiles it did not report:
  // - NoProfiles: the station holds none in that scope, so all go.
  // - Accepted: the ReportChargingProfiles messages of this request replace the
  //   scope; rows of earlier requests go (an EVSE that no longer has profiles
  //   sends no report, so the per-report delete never reached it). Rows of this
  //   request that arrived first stay.
  safeSubscribe('command.GetChargingProfiles', async (event: DomainEvent) => {
    const request = (event.payload.request ?? {}) as Record<string, unknown>;
    const response = (event.payload.response ?? {}) as { status?: string };
    const criteria = (request.chargingProfile ?? {}) as Record<string, unknown>;
    const hasCriteria = Object.values(criteria).some(
      (value) => value != null && !(Array.isArray(value) && value.length === 0),
    );
    if (hasCriteria) return;
    const evseId = typeof request.evseId === 'number' ? request.evseId : null;
    const requestId = typeof request.requestId === 'number' ? request.requestId : null;

    const stationId = lookups.resolveStationUuid(event.aggregateId);
    const cleared = clearedProfileRows.get(event.aggregateId) ?? [];
    if (response.status === 'NoProfiles') {
      clearedProfileRows.delete(event.aggregateId);
      const stationUuid = await stationId;
      if (stationUuid == null) return;
      await sql`
        DELETE FROM charging_profiles
        WHERE station_id = ${stationUuid} AND source = 'station_reported'
          AND (${evseId}::int IS NULL OR evse_id = ${evseId}::int)
      `;
    } else if (response.status === 'Accepted' && requestId != null) {
      const rows = stationId.then(async (stationUuid): Promise<RemovedProfileRow[]> => {
        if (stationUuid == null) return [];
        const stale = await sql<RemovedProfileRow[]>`
          DELETE FROM charging_profiles
          WHERE station_id = ${stationUuid} AND source = 'station_reported'
            AND (${evseId}::int IS NULL OR evse_id = ${evseId}::int)
            AND request_id IS DISTINCT FROM ${requestId}::int
          RETURNING evse_id, profile_data, created_at::text AS created_at
        `;
        return [...cleared, ...stale];
      });
      clearedProfileRows.delete(event.aggregateId);
      // Set before anything is awaited: the report may be handled while the rows are removed. A
      // failed removal is reported below; the report then just has no earlier time.
      removedProfileRows.set(event.aggregateId, { requestId, rows: rows.catch(() => []) });
      await rows;
    } else {
      return;
    }
    const stationUuid = await stationId;
    if (stationUuid == null) return;
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.chargingProfiles', stationUuid, siteId);
  });

  safeSubscribe('command.GetVariables', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const response = event.payload.response as Record<string, unknown>;
    const results = response.getVariableResult as Array<Record<string, unknown>> | undefined;
    if (results == null) return;

    for (const result of results) {
      const attrStatus = result.attributeStatus as string | undefined;
      if (attrStatus !== 'Accepted') continue;

      const component = result.component as Record<string, unknown> | undefined;
      if (component == null) continue;
      const componentName = (component.name as string | undefined) ?? '';
      const componentInstance = (component.instance as string | undefined) ?? null;
      const evse = component.evse as Record<string, unknown> | undefined;
      const evseId = evse != null ? ((evse.id as number | undefined) ?? null) : null;
      const connectorId = evse != null ? ((evse.connectorId as number | undefined) ?? null) : null;

      const variable = result.variable as Record<string, unknown> | undefined;
      if (variable == null) continue;
      const variableName = (variable.name as string | undefined) ?? '';
      const variableInstance = (variable.instance as string | undefined) ?? null;

      const attrType = (result.attributeType as string | undefined) ?? 'Actual';
      const value =
        typeof result.attributeValue === 'string' ||
        typeof result.attributeValue === 'number' ||
        typeof result.attributeValue === 'boolean'
          ? String(result.attributeValue)
          : null;

      await upsertStationConfiguration(sql, {
        stationUuid,
        component: componentName,
        componentInstance,
        evseId,
        connectorId,
        variable: variableName,
        variableInstance,
        value,
        attributeType: attrType,
        source: 'GetVariables',
      });
    }
    // The station Configurations tab (station_configurations written above).
    await notifyStationTab('station.configurations', stationUuid);
  });

  safeSubscribe('command.SetVariableMonitoring', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;
    const request = event.payload.request as Record<string, unknown> | undefined;
    const error = event.payload.error;
    if (typeof error === 'string') {
      await recordLowSignalMonitorFailure(
        { id: stationUuid, stationId: event.aggregateId },
        request,
        error,
        { pubsub, log: logger },
        { timedOut: event.payload.timedOut === true },
      );
      return;
    }
    const response = event.payload.response as Record<string, unknown> | undefined;
    await recordLowSignalMonitorResults(
      { id: stationUuid, stationId: event.aggregateId },
      request,
      response,
      { pubsub, log: logger },
    );
  });

  safeSubscribe('command.GetMonitoringReport', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;
    const error = event.payload.error;
    await recordLowSignalReportResult(
      { id: stationUuid, stationId: event.aggregateId },
      event.payload.request as Record<string, unknown> | undefined,
      typeof error === 'string'
        ? { error }
        : { response: event.payload.response as Record<string, unknown> | undefined },
      { pubsub, log: logger },
    );
  });

  safeSubscribe('command.GetBaseReport', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;
    await recordInventoryReportAnswer(
      sql,
      stationUuid,
      event.payload.request as Record<string, unknown> | undefined,
      event.payload.response as Record<string, unknown> | undefined,
    );
  });

  safeSubscribe('command.GetConfiguration', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const response = event.payload.response as Record<string, unknown>;
    const configKeys = response.configurationKey as Array<Record<string, unknown>> | undefined;
    if (configKeys == null) return;

    for (const configKey of configKeys) {
      const key = (configKey.key as string | undefined) ?? '';
      const value =
        typeof configKey.value === 'string' ||
        typeof configKey.value === 'number' ||
        typeof configKey.value === 'boolean'
          ? String(configKey.value)
          : null;
      if (key === '') continue;

      await upsertStationConfiguration(sql, {
        stationUuid,
        component: 'OCPP',
        componentInstance: null,
        evseId: null,
        connectorId: null,
        variable: key,
        variableInstance: null,
        value,
        attributeType: 'Actual',
        source: 'GetConfiguration',
      });
    }
    // The station Configurations tab (station_configurations written above).
    await notifyStationTab('station.configurations', stationUuid);
  });

  safeSubscribe('command.UpdateFirmware', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;
    try {
      const request = event.payload.request as Record<string, unknown>;
      const requestId = (request.requestId as number | undefined) ?? null;
      // 2.1: firmware.location, 1.6: location
      const firmware = request.firmware as Record<string, unknown> | undefined;
      const firmwareUrl =
        firmware != null
          ? ((firmware.location as string | undefined) ?? '')
          : ((request.location as string | undefined) ?? '');
      const retrieveDateTime =
        firmware != null
          ? ((firmware.retrieveDateTime as string | undefined) ?? null)
          : ((request.retrieveDate as string | undefined) ?? null);

      // Upsert by (station_id, request_id) so a pre-inserted row from a firmware
      // campaign (which carries campaign_id) is not duplicated. The pre-insert
      // already contains the firmware_url and retrieve_date_time, so the UPDATE
      // branch is a no-op for campaign-driven dispatches.
      //
      // Atomic via the partial unique index uniq_firmware_updates_station_request
      // (migration 0015) so concurrent dispatches and the API pre-insert cannot
      // double-insert. campaign_id is intentionally NOT touched on conflict --
      // the pre-insert is the source of truth for that linkage.
      if (requestId != null) {
        await sql`
        INSERT INTO firmware_updates (station_id, request_id, firmware_url, retrieve_date_time, initiated_at)
        VALUES (${stationUuid}, ${requestId}, ${firmwareUrl}, ${retrieveDateTime}, now())
        ON CONFLICT (station_id, request_id) WHERE request_id IS NOT NULL
        DO UPDATE SET
          firmware_url = EXCLUDED.firmware_url,
          retrieve_date_time = EXCLUDED.retrieve_date_time,
          updated_at = now()
      `;
      } else {
        // A version-native 1.6 report carries no requestId: one that arrived
        // before this command's result found no open row and recorded the
        // update on its own row. That row is this command's update: it takes the
        // command's URL instead of a second open row beside it (which a timeout
        // would mark and the sweep would end while the station runs it). Only a
        // report since the command could have been sent counts (the send wait
        // behind an outstanding CALL plus the reply wait).
        const adopted = await sql`
        UPDATE firmware_updates
        SET firmware_url = ${firmwareUrl}, retrieve_date_time = ${retrieveDateTime}, updated_at = now()
        WHERE id = (
          SELECT id FROM firmware_updates
          WHERE station_id = ${stationUuid}
            AND request_id IS NULL
            AND firmware_url = 'unknown'
            AND status IS NOT NULL
            AND initiated_at >= now() - make_interval(secs => ${(2 * OCPP_COMMAND_TIMEOUT_MS) / 1000})
          ORDER BY initiated_at DESC, id DESC
          LIMIT 1
        )
      `;
        if (adopted.count > 0) return;
        await sql`
        INSERT INTO firmware_updates (station_id, request_id, firmware_url, retrieve_date_time, initiated_at)
        VALUES (${stationUuid}, ${requestId}, ${firmwareUrl}, ${retrieveDateTime}, now())
      `;
      }

      // The station's answer. A refused update (Rejected, InvalidCertificate,
      // RevokedCertificate) or a command error never starts, so no status
      // notification follows: the update ends as Rejected and its campaign
      // station fails, so the campaign can complete. A timeout is left open,
      // since the station may have accepted and will report with this requestId:
      // its time is recorded and the worker ends the update when no report came
      // within the grace (failTimedOutFirmwareUpdates).
      // A version-native 1.6 UpdateFirmware has no requestId: its timeout marks the station's
      // newest open update without one, which the insert above wrote.
      // AcceptedCanceled cancels the update the station was running (L01.FR.24).
      if (event.payload.timedOut === true) {
        await markFirmwareUpdateTimedOut(sql, { stationUuid, requestId });
        return;
      }
      const response = event.payload.response as Record<string, unknown> | undefined;
      const commandError = event.payload.error as string | undefined;
      const responseStatus = typeof response?.status === 'string' ? response.status : null;
      const refused =
        responseStatus != null &&
        (FIRMWARE_UPDATE_REFUSED_RESPONSES as readonly string[]).includes(responseStatus);
      // Accepted, also by the empty answer of plain OCPP 1.6: the clock never ends this update.
      if (response != null && !refused && commandError == null) {
        const campaignId = await markFirmwareUpdateAccepted(sql, { stationUuid, requestId });
        // The progress page says since when the station is silent.
        if (campaignId != null) await notifyFirmwareCampaignChange(stationUuid, campaignId, false);
      }
      if (requestId == null) return;
      if (responseStatus === 'AcceptedCanceled') {
        const canceled = await failCanceledFirmwareCampaignUpdates(sql, {
          stationUuid,
          requestId,
          actor: 'ocpp',
          actorLabel: 'UpdateFirmware AcceptedCanceled',
        });
        for (const { campaignId, campaignCompleted } of canceled) {
          await notifyFirmwareCampaignChange(stationUuid, campaignId, campaignCompleted);
        }
        return;
      }
      if (!refused && commandError == null) return;
      const statusInfo = response?.statusInfo as
        | { reasonCode?: unknown; additionalInfo?: unknown }
        | undefined;
      const additionalInfo = refused
        ? typeof statusInfo?.additionalInfo === 'string'
          ? statusInfo.additionalInfo
          : typeof statusInfo?.reasonCode === 'string'
            ? statusInfo.reasonCode
            : null
        : (commandError ?? null);
      const rejected = await rejectFirmwareUpdate(sql, {
        stationUuid,
        requestId,
        reasonCode: responseStatus != null && refused ? responseStatus : 'CommandFailed',
        additionalInfo,
        actor: 'ocpp',
        actorLabel: 'UpdateFirmware not started',
      });
      if (rejected != null) {
        await notifyFirmwareCampaignChange(
          stationUuid,
          rejected.campaignId,
          rejected.campaignCompleted,
        );
      }
    } finally {
      // The station Firmware tab (firmware_updates written above).
      await notifyStationTab('station.firmware', stationUuid);
    }
  });

  safeSubscribe('command.GetLog', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const request = event.payload.request as Record<string, unknown>;
    const requestId = (request.requestId as number | undefined) ?? null;
    const logType = (request.logType as string | undefined) ?? null;
    const log = request.log as Record<string, unknown> | undefined;
    const remoteLocation = log != null ? ((log.remoteLocation as string | undefined) ?? '') : null;

    // The station may report Uploading before this projection runs (it starts the upload
    // right after its answer): complete the row that status notification created.
    if (requestId != null) {
      const completed = await sql`
        UPDATE log_uploads
        SET log_type = ${logType}, remote_location = ${remoteLocation}, initiated_at = now(),
            updated_at = now()
        WHERE station_id = ${stationUuid} AND request_id = ${requestId}
          AND remote_location IS NULL AND initiated_at IS NULL
      `;
      if (completed.count > 0) return;
    }
    await sql`
      INSERT INTO log_uploads (station_id, request_id, log_type, remote_location, initiated_at)
      VALUES (${stationUuid}, ${requestId}, ${logType}, ${remoteLocation}, now())
    `;
  });

  safeSubscribe('command.GetDiagnostics', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const request = event.payload.request as Record<string, unknown>;
    const location = (request.location as string | undefined) ?? null;

    // A DiagnosticsStatusNotification that arrived first (the station reports right after
    // its answer) started a row without a command: complete it instead of adding a second.
    const completed = await sql`
      UPDATE log_uploads
      SET log_type = 'DiagnosticsLog', remote_location = ${location}, initiated_at = now(),
          updated_at = now()
      WHERE id = (
        SELECT id FROM log_uploads
        WHERE station_id = ${stationUuid} AND request_id IS NULL
        ORDER BY created_at DESC LIMIT 1
      )
      AND initiated_at IS NULL AND remote_location IS NULL
      AND status IN ('Uploading', 'Uploaded', 'UploadFailed')
      AND created_at > now() - interval '5 minutes'
    `;
    if (completed.count > 0) return;
    await sql`
      INSERT INTO log_uploads (station_id, log_type, remote_location, initiated_at)
      VALUES (${stationUuid}, 'DiagnosticsLog', ${location}, now())
    `;
  });

  // command.ReserveNow: Accepted records the station's acknowledgement, any
  // other answer rolls back a hold the station never accepted
  // (reservation-projections.ts).
  const retryRefusedStop = createRefusedStopRetry(deps);
  safeSubscribe('command.StopRefused', async (event: DomainEvent) => {
    await retryRefusedStop(event.aggregateId, String(event.payload.transactionId));
  });

  safeSubscribe('command.ReserveNow', async (event: DomainEvent) => {
    await projectReserveNowResult(deps, event);
  });

  // ---- EV Charging Needs and Schedules ----

  safeSubscribe('ocpp.NotifyEVChargingNeeds', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const evseId = payload.evseId as number;
    const chargingNeeds = payload.chargingNeeds as Record<string, unknown>;
    const departureTime = (chargingNeeds.departureTime as string | undefined) ?? null;
    const requestedEnergyTransfer =
      (chargingNeeds.requestedEnergyTransfer as string | undefined) ?? null;
    const controlMode = (chargingNeeds.controlMode as string | undefined) ?? null;
    const maxScheduleTuples = (payload.maxScheduleTuples as number | undefined) ?? null;

    await sql`
      INSERT INTO ev_charging_needs (station_id, evse_id, charging_needs, departure_time, requested_energy_transfer, control_mode, max_schedule_tuples)
      VALUES (${stationUuid}, ${evseId}, ${sql.json(asJson(chargingNeeds))}, ${departureTime}, ${requestedEnergyTransfer}, ${controlMode}, ${maxScheduleTuples})
      ON CONFLICT (station_id, evse_id)
      DO UPDATE SET charging_needs = EXCLUDED.charging_needs, departure_time = EXCLUDED.departure_time,
        requested_energy_transfer = EXCLUDED.requested_energy_transfer, control_mode = EXCLUDED.control_mode,
        max_schedule_tuples = EXCLUDED.max_schedule_tuples, updated_at = now()
    `;

    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.evChargingNeeds', stationUuid, siteId);

    // The handler answered Accepted only with a transaction to address the
    // TxProfile to (K15.FR.07); otherwise it answered NoChargingProfile and
    // nothing is sent.
    const transactionId = (payload.transactionId as string | null | undefined) ?? null;
    if (transactionId == null) {
      // On a load-managed station load management's own TxProfile or connector default
      // carries the EV's limit: the next cycle reads the new needs.
      recomputeLoadManagement(event.aggregateId, 'iso15118_needs');
      return;
    }
    try {
      const { computeAndSendChargingProfile } =
        await import('../services/charging-profile-computer.js');
      await computeAndSendChargingProfile(
        sql,
        pubsub,
        {
          stationUuid,
          stationOcppId: event.aggregateId,
          evseId,
          transactionId,
          chargingNeeds,
          maxScheduleTuples,
        },
        siteRows,
      );
    } catch (err) {
      logger.error(
        { err, stationId: event.aggregateId, evseId },
        'ISO 15118 profile computation failed',
      );
    }
  });

  safeSubscribe('ocpp.NotifyEVChargingSchedule', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const evseId = (payload.evseId as number | undefined) ?? 0;
    const timeBase = (payload.timeBase as string | undefined) ?? null;
    const chargingSchedule = payload.chargingSchedule ?? {};
    const withinLimits = (payload.withinLimits as boolean | undefined) ?? null;

    await sql`
      INSERT INTO ev_charging_schedules (station_id, evse_id, time_base, charging_schedule, within_limits)
      VALUES (${stationUuid}, ${evseId}, ${timeBase}, ${sql.json(asJson(chargingSchedule))}, ${withinLimits})
    `;

    // The handler answered Rejected: start a renegotiation (K15.FR.13).
    if (withinLimits === false) {
      try {
        const { renegotiateChargingNeedsProfile } =
          await import('../services/charging-profile-computer.js');
        const sent = await renegotiateChargingNeedsProfile(sql, pubsub, {
          stationUuid,
          stationOcppId: event.aggregateId,
          evseId,
        });
        if (!sent) {
          logger.warn(
            { stationId: event.aggregateId, evseId },
            'EV schedule exceeds the CSMS schedule again, no further renegotiation',
          );
        }
      } catch (err) {
        logger.error(
          { err, stationId: event.aggregateId, evseId },
          'ISO 15118 renegotiation failed',
        );
      }
    }
    const siteId = await lookups.resolveSiteId(stationUuid);
    await notify.notifyChange('station.evChargingNeeds', stationUuid, siteId);
  });

  // ---- Offline Command Queue ----

  safeSubscribe('command.Queued', async (event: DomainEvent) => {
    const payload = event.payload;
    const commandId = payload.commandId as string;
    const stationId = payload.stationId as string;
    const action = payload.action as string;
    const cmdPayload = payload.payload as Record<string, unknown>;
    const version = (payload.version as string | undefined) ?? null;

    if (payload.refused === true) {
      if (await returnRefusedCommand(sql, commandId, cmdPayload)) {
        await notifyMessageLogChanged(stationId);
      }
      return;
    }

    const ttlHours = await getOfflineCommandTtlHours();

    // A command for a station deleted meanwhile is dropped (the queue has an FK
    // to charging_stations.station_id and the commands could never be sent).
    const inserted = await sql`
      INSERT INTO offline_command_queue (station_id, command_id, action, payload, version, expires_at)
      SELECT
        ${stationId}, ${commandId}, ${action},
        ${sql.json(asJson(cmdPayload))}, ${version},
        now() + ${String(ttlHours) + ' hours'}::interval
      WHERE EXISTS (SELECT 1 FROM charging_stations WHERE station_id = ${stationId})
      ON CONFLICT (command_id) DO NOTHING
    `;
    // The station's OCPP message log lists queued commands as Queued.
    if (inserted.count > 0) await notifyMessageLogChanged(stationId);
  });

  // ---- OCPP 2.1 Stub Persistence ----

  safeSubscribe('ocpp.BatterySwap', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const eventType = (payload.eventType as string | undefined) ?? 'Unknown';
    const transactionId = (payload.transactionId as string | undefined) ?? null;
    const idToken = payload.idToken ?? null;

    await sql`
      INSERT INTO battery_swap_events (station_id, event_type, transaction_id, id_token)
      VALUES (${stationUuid}, ${eventType}, ${transactionId}, ${idToken != null ? sql.json(asJson(idToken)) : null})
    `;
  });

  safeSubscribe('ocpp.NotifyPeriodicEventStream', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const streamId = (payload.id as number | undefined) ?? 0;
    const data = payload.data ?? [];

    await sql`
      INSERT INTO periodic_event_streams (station_id, stream_id, base_time, data)
      VALUES (${stationUuid}, ${streamId}, ${getString(payload, 'basetime')}, ${sql.json(asJson(data))})
    `;
  });

  safeSubscribe('ocpp.VatNumberValidation', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const vatNumber = (payload.vatNumber as string | undefined) ?? null;
    const evseId = (payload.evseId as number | undefined) ?? null;

    await sql`
      INSERT INTO vat_number_validations (station_id, vat_number, evse_id)
      VALUES (${stationUuid}, ${vatNumber}, ${evseId})
    `;
  });

  safeSubscribe('ocpp.NotifyAllowedEnergyTransfer', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const transactionId = (payload.transactionId as string | undefined) ?? null;
    const allowedEnergyTransfer = payload.allowedEnergyTransfer ?? null;

    await sql`
      INSERT INTO allowed_energy_transfer_events (station_id, transaction_id, allowed_energy_transfer)
      VALUES (${stationUuid}, ${transactionId}, ${allowedEnergyTransfer != null ? sql.json(asJson(allowedEnergyTransfer)) : null})
    `;
  });

  safeSubscribe('ocpp.NotifyDERAlarm', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const controlType = (payload.controlType as string | undefined) ?? null;
    const ts = (payload.timestamp as string | undefined) ?? null;
    const gridEventFault = payload.gridEventFault ?? null;
    const gridEventFaultJson = gridEventFault != null ? sql.json(asJson(gridEventFault)) : null;

    await sql`
      INSERT INTO der_alarm_events (station_id, control_type, timestamp, grid_event_fault)
      VALUES (${stationUuid}, ${controlType}, ${ts}, ${gridEventFaultJson})
    `;
  });

  safeSubscribe('ocpp.NotifyDERStartStop', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const controlType = (payload.controlType as string | undefined) ?? null;
    const started = (payload.started as boolean | undefined) ?? null;
    const ts = (payload.timestamp as string | undefined) ?? null;

    await sql`
      INSERT INTO der_start_stop_events (station_id, control_type, started, timestamp)
      VALUES (${stationUuid}, ${controlType}, ${started}, ${ts})
    `;
  });

  safeSubscribe('ocpp.ReportDERControl', async (event: DomainEvent) => {
    const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
    if (stationUuid == null) return;

    const payload = event.payload;
    const requestId = (payload.requestId as number | undefined) ?? null;
    const tbc = (payload.tbc as boolean | undefined) ?? false;
    const derControl = payload.derControl ?? null;

    // ReportDERControlRequest has no seqNo (2.1 schema), so seq_no stays null.
    await sql`
      INSERT INTO der_control_reports (station_id, request_id, tbc, der_control)
      VALUES (${stationUuid}, ${requestId}, ${tbc}, ${derControl != null ? sql.json(asJson(derControl)) : null})
    `;
  });

  // ---- Load management recompute triggers (last, after the state projections) ----

  // A station that reconnected without a boot may have lost a limit sent while
  // it was away: send its limits again, and compute the site again at once.
  safeSubscribe('station.Connected', async (event: DomainEvent) => {
    // A reconnected station may answer reading requests again.
    forgetFollowReadingStation(followReadingDeps, event.aggregateId);
    await markLimitsForResend(event.aggregateId, 'reconnect');
    recomputeLoadManagement(event.aggregateId, 'station_connected');
  });

  safeSubscribe('station.Disconnected', (event: DomainEvent) => {
    // A second reading request is never sent to a station that went away.
    forgetFollowReadingStation(followReadingDeps, event.aggregateId);
    recomputeLoadManagement(event.aggregateId, 'station_disconnected');
    return Promise.resolve();
  });

  // A connector that starts, pauses or stops charging, or is freed, changes
  // what its site needs; the cycle is debounced per site.
  safeSubscribe('ocpp.StatusNotification', (event: DomainEvent) => {
    recomputeLoadManagement(event.aggregateId, 'status_changed');
    return Promise.resolve();
  });

  // Started and Ended of both versions (1.6 Start and StopTransaction map to them).
  safeSubscribe('ocpp.TransactionEvent', async (event: DomainEvent) => {
    const eventType = event.payload.eventType;
    const stationId = event.payload.stationId;
    if ((eventType !== 'Started' && eventType !== 'Ended') || typeof stationId !== 'string') return;
    // The station ended the transaction, so its TxProfiles end with it (its
    // retired EVSE records go); a session the CSMS ended is not this event, so a
    // TxProfile it may hold stays counted.
    const transactionId = event.payload.transactionId;
    if (eventType === 'Ended' && typeof transactionId === 'string' && transactionId !== '') {
      const stationUuid = await lookups.resolveStationUuid(stationId);
      if (stationUuid != null) {
        await applyLimitEvent(
          event,
          stationUuid,
          { type: 'txProfileEnded', transactionId },
          'Dropping the TxProfiles of an ended transaction failed',
        );
      }
    }
    recomputeLoadManagement(
      stationId,
      eventType === 'Started' ? 'session_started' : 'session_ended',
    );
  });
}

/**
 * Whether a session with an energy limit reached it. A failed read is logged
 * at warn and the next reading checks again.
 */
async function sessionEnergyLimitReached(
  sql: postgres.Sql,
  sessionId: string,
  log: Pick<ProjectionDeps['logger'], 'warn'>,
): Promise<boolean> {
  try {
    return await energyLimitReached(sql, sessionId);
  } catch (err) {
    log.warn({ err, sessionId }, 'Energy limit read failed; the next reading checks again');
    return false;
  }
}
