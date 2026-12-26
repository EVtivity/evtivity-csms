// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import type { DomainEvent } from '@evtivity/lib';
import {
  isSiteFreeVendEnabledByStation,
  getElectricityRatePeriodsForSite,
  sessionElectricityCost,
  getCompanyCurrency,
  applyEvseChargingState,
  getCompanyTaxBasis,
  snapshotSessionTariff,
  storeRunningCost,
  openFirstTariffSegment,
  repriceSessionForDriver,
  resolveStationTariff,
  stampSessionChargingKind,
  stationHasSeveralKinds,
  sendSessionTariffChange,
  loadEvseChargingKind,
  resolvableKind,
  repriceSessionForChargingKind,
  isSplitBillingEnabled,
  priceSessionAt,
  loadSessionPricing,
  storeFinalCost,
  chargeUnderLimits,
  CEILING_TOLERANCE_CENTS,
  closeSegmentsAt,
  eventTimeAtMostNow,
  sessionIdleMinutesAt,
  measureSession,
  measureSessionEnd,
  setRemoteStartClock,
  pgConnectionErrorKind,
  SESSION_END_FAILED_REASON,
  findVehicleIdOwners,
  markSitePlanStale,
  withBookedReservationFee,
} from '@evtivity/database';
import type { RegisterSample, TariffPriceSnapshot } from '@evtivity/database';
import { recordReportedPhaseCount, requestLoadManagementRecompute } from '@evtivity/database';
import {
  isStartableOcpiToken,
  OCPI_START_CONTEXT_MINUTES,
  sessionSiteIdSql,
} from '@evtivity/database';
import {
  linkGuestSessionToCharging,
  linkTerminalSession,
  withPaymentActor,
} from '@evtivity/payments';
import { cardMayAuthorizeVehicleId, isVehicleIdType } from '@evtivity/lib/vehicle-id';
import { findLinkableStationTokenMatch } from '../../authorization/station-token-match.js';
import { judgeStart } from '@evtivity/lib/session-judge';
import type { Arrival } from '@evtivity/lib/session-judge';
import type { ProjectionDeps } from '../projection-support/context.js';
import type { ProjectionAttempt } from '../projection-retry.js';
import { linkStartedReservation, markReservationUsed } from '../reservation-projections.js';
import {
  runPaymentGate,
  trackRunningFleetCreditNotices,
  trackRunningUsageLimitNotices,
} from './payment-gate.js';
import { runSegmentPaymentGate } from './segment-payment-gate.js';
import { noteCostLimitReached, repeatSessionStop } from './payment-stop.js';
import { settleTransactionEnded } from './settlement.js';
import { recordStationCost } from './station-cost.js';
import { REUSED_TRANSACTION_ID_EVENT, reusedTransaction } from './reused-transaction.js';
import type { SessionLifecycleState } from './state.js';
import { getString } from '../projection-support/payload.js';
import { requestCsmsSessionEnd, SESSION_ENDED_BY_CSMS } from '../csms-session-end.js';
import { isTariffFree } from '@evtivity/lib/payment-helpers';
import {
  generateId,
  calculateCo2AvoidedKg,
  notificationMoney,
  costContainsTax,
  chargedCostBreakdown,
  publishOcppCommand,
} from '@evtivity/lib';
import { dispatchDriverNotification, ALL_TEMPLATES_DIRS } from '../notification-dispatcher.js';
import { eventRegisters } from '../meter-units.js';
import { arrivalOfEvent, judgedText } from '../station-queue.js';
import {
  projectionLane,
  sessionGatedKey,
  sessionPricedKey,
  sessionBilledKey,
  transactionKey,
} from '../projection-queue.js';
import { isUnbilledTimeoutEnd } from '../session-cost.js';
import {
  autochargeNoticeVariables,
  linkAutochargeSession,
  linkCapturedVehicle,
  readVehicleCapture,
  recordSessionVehicleCapture,
  ownVehicleDecides,
  resolveAutochargeVehicle,
} from './vehicle-capture.js';
import { linkSessionVehicle } from './session-vehicle-link.js';

/** OCPP 2.1 PreconditioningStatusEnumType values a session stores. */
const PRECONDITIONING_STATUSES: ReadonlySet<string> = new Set([
  'Unknown',
  'Ready',
  'NotReady',
  'Preconditioning',
]);

const CHARGING_STATE_TO_STATUS: Record<string, string> = {
  Charging: 'charging',
  EVConnected: 'ev_connected',
  SuspendedEV: 'suspended_ev',
  SuspendedEVSE: 'suspended_evse',
  Idle: 'idle',
  Discharging: 'discharging',
};

/**
 * A TransactionEvent the station queued while offline and sent after it
 * reconnected (E04.FR.03). It bills its session but never sets the live
 * connector status: the station reports its current state after the
 * reconnect (B04), and its newer timestamp would hide those reports.
 */
function isOfflineEvent(payload: DomainEvent['payload']): boolean {
  return payload['offline'] === true;
}

const SESSION_UPDATE_THROTTLE_MS = 15 * 60 * 1000;

// How long a transaction projection waits for the station lane to create an
// EVSE the station just reported (see the Started insert).
const EVSE_LANE_WAIT_MS = 5000;

function getSessionId(rows: postgres.RowList<postgres.Row[]>): string | null {
  const row = rows[0];
  if (row == null) return null;
  return row.id as string;
}

/** The energy registers an Ended carries: its meter values, and the 1.6 meterStop. */
function endSamples(payload: DomainEvent['payload'], timestamp: string): RegisterSample[] {
  const samples: RegisterSample[] = eventRegisters(payload.meterValues).map((r) => ({
    ...r,
    stationAt: new Date(r.stationAt),
  }));
  const meterStop = payload.meterStop != null ? Number(payload.meterStop) : Number.NaN;
  if (
    Number.isFinite(meterStop) &&
    Math.round(samples.at(-1)?.registerWh ?? Number.NaN) !== meterStop
  ) {
    samples.push({ stationAt: new Date(timestamp), registerWh: meterStop, context: 'end' });
  }
  return samples;
}

/** The fields of a TransactionEvent every event type reads. */
/** The OCPP 2.1 remoteStartId a transaction event carries, else null (1.6 has none). */
function startedRemoteStartId(payload: DomainEvent['payload']): number | null {
  const value = payload['remoteStartId'];
  return typeof value === 'number' ? value : null;
}

/** The EVSE number a transaction event names, 0 when it names none. */
function eventEvseId(payload: DomainEvent['payload']): number {
  if (typeof payload.evseId === 'number') return payload.evseId;
  return typeof payload.evseId === 'string' ? parseInt(payload.evseId, 10) : 0;
}

/** The connector number a transaction event names (1.6 connectorId, 2.x evse.connectorId), else null. */
function eventConnectorId(payload: DomainEvent['payload']): number | null {
  return typeof payload.connectorId === 'number' ? payload.connectorId : null;
}

interface TransactionEventContext {
  event: DomainEvent;
  /** The projection run, for the steps a rerun must not repeat. */
  attempt: ProjectionAttempt;
  payload: DomainEvent['payload'];
  stationId: string;
  stationUuid: string;
  transactionId: string;
  seqNo: number;
  triggerReason: string;
  /** The time the station gave, as sent: the event's identity. */
  timestamp: string;
  /** How old the event can be (station-queue.ts). */
  arrival: Arrival;
  payloadJson: string;
  /** 2.1 numberOfPhasesUsed (0 to 3) as the station reported it; null when omitted. */
  numberOfPhasesUsed: number | null;
}

/** The start of the session: the station's own time while it can be right (`judgeStart`). */
function startTime(tx: TransactionEventContext): string {
  const { startedAt, offsetMs } = judgeStart(new Date(tx.timestamp), tx.arrival);
  return offsetMs === 0 ? tx.timestamp : startedAt.toISOString();
}

/** What resolveStartedSession resolved for the session, read by completeStartedSession. */
/**
 * How long an ended prepaid session without its debit still reserves its cost
 * from the token's balance (`linkPrepaidToken`).
 */
const UNSETTLED_RESERVATION_HOURS = 24;

interface StartedContext {
  sessionId: string;
  isFreeVend: boolean;
  driverUuid: string | null;
  isRoamingSession: boolean;
  guestStatus: string | null;
  guestHasHold: boolean;
  guestEmail: string | null;
  guestLanguage: string | null;
  tokenLookup: {
    id: string;
    driverId: string | null;
    /** The fleet of a fleet card no member holds (billed on account to it); else null. */
    fleetCardFleetId: string | null;
    /** The credit a prepaid token's session may spend (its cost ceiling); null when not prepaid. */
    prepaidCreditCents: number | null;
  } | null;
  sessionTariff: TariffPriceSnapshot | null;
  linkedReservationId: string | null;
  /** The Autocharge vehicle that authorized the session (its driver is driverUuid). */
  autochargeVehicleId: string | null;
}

/** A station that still reports such a transaction is asked again to stop this often. */
const REUSED_ID_STOP_INTERVAL_MS = 60_000;

/** The largest value `charging_sessions.meter_start` and `meter_stop` hold (integer columns). */
const METER_REGISTER_MAX = 2_147_483_647;

/**
 * The meter register of a start or an end, null when absent or not storable: a wrong multiplier or
 * unit must not cost the session itself (no session means no payment gate and no bill).
 */
function meterRegister(value: unknown): number | null {
  const register = value != null ? Number(value) : Number.NaN;
  return Math.abs(register) <= METER_REGISTER_MAX ? register : null;
}

/**
 * The TransactionEvent projection: Started, Updated and Ended, and the end of
 * a session the CSMS ends because the station will not.
 */
export class TransactionProjector {
  constructor(
    private readonly deps: ProjectionDeps,
    private readonly state: SessionLifecycleState,
    /** Projects the meter values an Ended carries (event-projections.ts). */
    private readonly projectReadings: (
      event: DomainEvent,
      attempt: ProjectionAttempt,
    ) => Promise<void>,
  ) {}

  async project(event: DomainEvent, attempt: ProjectionAttempt): Promise<void> {
    const payload = event.payload;
    const eventType = payload.eventType as string;
    const stationId = payload.stationId as string;
    const stationUuid = await this.deps.lookups.resolveStationUuid(stationId);
    if (stationUuid == null) return;

    const transactionId = payload.transactionId as string;
    const seqNo = payload.seqNo as number;
    const triggerReason = payload.triggerReason as string;
    const timestamp = payload.timestamp as string;
    // The meter values are stored as meter_values.
    const payloadJson = JSON.stringify({ ...payload, meterValues: undefined });
    const phasesUsed = payload['numberOfPhasesUsed'];
    const numberOfPhasesUsed = typeof phasesUsed === 'number' ? phasesUsed : null;

    const tx: TransactionEventContext = {
      event,
      attempt,
      payload,
      stationId,
      stationUuid,
      transactionId,
      seqNo,
      triggerReason,
      timestamp,
      arrival: arrivalOfEvent(payload.arrival, event.occurredAt),
      payloadJson,
      numberOfPhasesUsed,
    };

    if (event.eventType !== SESSION_ENDED_BY_CSMS && (await this.refuseReusedId(tx))) return;

    if (eventType === 'Started') {
      await this.projectStarted(tx);
    } else if (eventType === 'Updated') {
      await this.projectUpdated(tx);
    } else if (eventType === 'Ended') {
      await this.projectEnded(tx);
    }

    if (numberOfPhasesUsed != null && eventType !== 'Ended') {
      try {
        await attempt.memo('phases:reported', () =>
          recordReportedPhaseCount(this.deps.sql, stationUuid, transactionId, numberOfPhasesUsed),
        );
      } catch (err: unknown) {
        this.deps.logger.warn(
          { err, stationId, transactionId },
          'Recording the reported phase count failed',
        );
      }
    }

    // Local cost calculation (OCPP 2.1 I08, I11, I12): after the event's
    // projection, so the Ended comparison reads the stored final cost.
    const stationTariffId = getString(payload, 'stationTariffId');
    if (stationTariffId != null || payload.costDetails != null) {
      await attempt.once(`${eventType}:station-cost`, () =>
        recordStationCost(this.deps.sql, this.deps.logger, {
          stationUuid,
          transactionId,
          eventType,
          stationTariffId,
          costDetails: payload.costDetails,
        }),
      );
    }
  }

  private async publishTransactionScreen(
    tx: TransactionEventContext,
    sessionId: string,
    kind: 'started' | 'updated' | 'ended',
    chargingState: string | null,
  ): Promise<void> {
    const { stationId } = tx;
    try {
      const [stationRow] = await this.deps.sql`
          SELECT ocpp_protocol FROM charging_stations WHERE id = ${tx.stationUuid}
        `;
      const protocol = (stationRow?.ocpp_protocol as string | null | undefined) ?? null;
      await this.deps.notify.publishStationMessageTransaction(
        { stationUuid: tx.stationUuid, stationId, protocol },
        sessionId,
        kind,
        chargingState,
      );
    } catch (err) {
      this.deps.logger.debug(
        { err, sessionId, kind },
        'Station protocol lookup failed; continuing',
      );
    }
  }

  /**
   * True when the station already sent this event: the transaction's session
   * has a transaction_events row with the same event type, seqNo, timestamp and
   * triggerReason. A station resends an event it got no response to (OCPP
   * 2.1 E13.FR.02, 1.6 section 3.7.1 for StartTransaction and
   * StopTransaction) and replays its offline queue after a reconnect
   * (E04.FR.02), under a new message id (finding JB-6). A resent event is
   * answered normally and its projection is skipped: no second row, and no
   * second idle, cost, settlement or notice. seqNo alone would do for a
   * station that follows E 1.3.2.1 (seqNo increases by 1 per event); the
   * full identity keeps a different event of a station that reuses a seqNo,
   * and the CSMS end (`csms-session-end.ts`, MAX(seq_no) + 1) never matches
   * the station's own Ended.
   *
   * Every event of one transaction projects on its transaction lane, one at
   * a time, so the first delivery wrote its row before the resend is
   * checked. A resend projected on another OCPP pod while the first delivery
   * is still projecting is not caught here, but the unique key
   * `uq_transaction_events_event` (the same identity) and the inserts'
   * ON CONFLICT DO NOTHING keep it to one row. Memoized: a
   * projection retry keeps the first answer although the first run has
   * since written this event's row.
   */
  private isResentEvent(
    tx: TransactionEventContext,
    eventType: 'started' | 'updated' | 'ended',
  ): Promise<boolean> {
    return tx.attempt.memo(`${eventType}:resent`, async () => {
      const rows = await this.deps.sql`
        SELECT te.session_id FROM transaction_events te
        JOIN charging_sessions cs ON cs.id = te.session_id
        WHERE cs.station_id = ${tx.stationUuid}
          AND cs.transaction_id = ${tx.transactionId}
          AND te.event_type = ${eventType}
          AND te.seq_no = ${tx.seqNo}
          AND te.timestamp = ${tx.timestamp}::timestamptz
          AND te.trigger_reason = ${tx.triggerReason}
        LIMIT 1
      `;
      const sessionId = rows[0]?.session_id as string | undefined;
      if (sessionId == null) return false;
      this.deps.logger.info(
        {
          stationId: tx.stationId,
          transactionId: tx.transactionId,
          sessionId,
          eventType,
          seqNo: tx.seqNo,
        },
        'Resent TransactionEvent already projected; skipped',
      );
      return true;
    });
  }

  /**
   * An Ended for a session that has already ended through another Ended: the
   * station's own Ended after the CSMS ended the session (csms-session-end.ts,
   * superseded or ghost), whose end priced, settled and receipted it. Only
   * the event row is recorded: running the end again would move the end time
   * and energy, reprice the session and store a final cost other than the
   * one settled. A session the payment gate faulted before the station's
   * Ended has no ended row yet and takes the normal path. Memoized: a
   * projection retry of an Ended whose first run ended the session keeps
   * the first answer (false) and finishes its settlement.
   */
  private async recordLateEnded(tx: TransactionEventContext): Promise<boolean> {
    const ended = await tx.attempt.memo('ended:late', async () => {
      const [row] = await this.deps.sql`
        SELECT cs.id, cs.status FROM charging_sessions cs
        WHERE cs.station_id = ${tx.stationUuid}
          AND cs.transaction_id = ${tx.transactionId}
          AND cs.status <> 'active'
          AND cs.ended_at IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM transaction_events te
            WHERE te.session_id = cs.id AND te.event_type = 'ended'
          )
      `;
      return row != null ? { id: row.id as string, status: row.status as string } : null;
    });
    if (ended == null) return false;
    await this.deps.sql`
      INSERT INTO transaction_events (session_id, event_type, seq_no, timestamp, trigger_reason, payload, number_of_phases_used)
      VALUES (${ended.id}, 'ended', ${tx.seqNo}, ${tx.timestamp}, ${tx.triggerReason}, ${tx.payloadJson}, ${tx.numberOfPhasesUsed})
      ON CONFLICT DO NOTHING
    `;
    this.deps.logger.info(
      {
        stationId: tx.stationId,
        transactionId: tx.transactionId,
        sessionId: ended.id,
        sessionStatus: ended.status,
        seqNo: tx.seqNo,
      },
      'Ended for a session that already ended; event recorded, session left as settled',
    );
    return true;
  }

  /** The stored EVSE the event names, or null (none named, or not known). */
  private async resolveNamedEvse(tx: TransactionEventContext): Promise<string | null> {
    const { event, payload, stationId, stationUuid } = tx;
    const ocppEvseId = eventEvseId(payload);
    const known = await this.deps.lookups.resolveEvseUuid(stationUuid, ocppEvseId);
    if (known != null || ocppEvseId <= 0 || projectionLane(event) === stationId) return known;
    // The EVSE is created by the projection of the station's first
    // StatusNotification, which runs on the station lane, while this event runs
    // on the transaction lane. The station sent that StatusNotification before
    // this event, so its projection is already queued: wait for the station
    // lane (bounded) and look again. An event already on the station lane never
    // waits for its own lane.
    await this.state.projectionQueue.settled([stationId], EVSE_LANE_WAIT_MS);
    return this.deps.lookups.resolveEvseUuid(stationUuid, ocppEvseId, true);
  }

  /**
   * The session took its EVSE, at the start or in the first event that names it
   * (`takeNamedPlace`): every other active session there is over. A new
   * transaction on an EVSE means the previous one ended without a proper Ended
   * event (e.g., station rebooted, connection lost). Such a session is ended the
   * normal way, as completed with its final cost, settlement, and receipt:
   * requestCsmsSessionEnd claims it while it is still
   * active (P5) and queues a CSMS end behind this event. Only sessions the CSMS
   * knew when this event arrived (its own clock, a station's may be wrong): an
   * event projected late, after a database outage, never ends a newer session.
   * Only the newer session replaces the older one: a transaction a station sends
   * late from its queue may have started before the one that runs there now. One
   * that starts live is the newest, whatever the station's clock says.
   */
  private async endOthersOnEvse(tx: TransactionEventContext, sessionId: string): Promise<void> {
    const arrivedAt = (tx.event.occurredAt ?? new Date()).toISOString();
    const stale = await this.deps.sql`
          SELECT other.id FROM charging_sessions other
          JOIN charging_sessions own ON own.id = ${sessionId} AND other.evse_id = own.evse_id
          WHERE other.station_id = ${tx.stationUuid} AND other.status = 'active'
            AND other.id != own.id
            AND other.created_at <= ${arrivedAt}::timestamptz
            AND (${!tx.arrival.queued} OR other.started_at <= own.started_at)
        `;
    for (const r of stale) {
      const staleId = r['id'] as string;
      try {
        await requestCsmsSessionEnd(this.deps.sql, this.deps.eventBus, staleId, 'Superseded');
      } catch (err: unknown) {
        this.deps.logger.error({ err, sessionId: staleId }, 'Failed to end a superseded session');
      }
    }
  }

  /**
   * Links the session to its reservation: the echoed reservation id, or the
   * holder's live hold on this EVSE (G12). A start by someone else leaves the
   * hold active with its fee waived (G13, reservation-projections.ts). Run at
   * the start, and again when a later event brings what was missing: the idToken
   * (cable first, E02.FR.01), the reservation id (E02.FR.03) or the EVSE (RFID
   * first, E01.FR.16). `awaitingToken`: nobody presented a token yet, so nobody
   * took a hold either (finding F9).
   */
  private async linkHold(
    tx: TransactionEventContext,
    sessionId: string,
    awaitingToken: boolean,
  ): Promise<string | null> {
    const { payload } = tx;
    try {
      return await linkStartedReservation(this.deps, {
        sessionId,
        stationUuid: tx.stationUuid,
        stationOcppId: tx.stationId,
        ocppReservationId: typeof payload.reservationId === 'number' ? payload.reservationId : null,
        idToken: (payload.idToken as string | null | undefined) ?? null,
        awaitingToken,
        attempt: tx.attempt,
      });
    } catch (err) {
      // A lost connection goes to the projection retry. These statements run
      // outside a `once` step, so even an interrupted one is retried, and the
      // rerun finds the reservation through the session's link (the taken
      // hold through its waiver guard). On the last run it continues: the
      // gate must still run (P11), at the cost of a missing reservation link.
      if (pgConnectionErrorKind(err) != null && !tx.attempt.isLast) throw err;
      this.deps.logger.debug({ err, sessionId }, 'Reservation linking failed; continuing');
      return null;
    }
  }

  /** True while nobody presented a token for the session (cable first, E02) and it is not free vend. */
  private async awaitsToken(tx: TransactionEventContext, sessionId: string): Promise<boolean> {
    if (tx.payload.idToken != null) return false;
    const [row] = await this.deps.sql`
      SELECT 1 FROM charging_sessions cs
      WHERE cs.id = ${sessionId} AND NOT cs.free_vend AND NOT cs.is_roaming
        AND cs.driver_id IS NULL AND cs.token_id IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM transaction_events te
          WHERE te.session_id = cs.id AND te.payload->>'idToken' IS NOT NULL
        )
    `;
    return row != null;
  }

  /**
   * Stores the EVSE and connector a 2.x station names after the start (finding
   * F2): the first event after the EV is connected carries them (E01.FR.16),
   * and with TxStartPoint Authorized the transaction starts before that. The
   * session then gets what the start would have done for its EVSE: the other
   * sessions there end, it is priced at the EVSE's kind, load management and
   * the station watch know its place. A session that ends with this event only
   * gets its place and price: it replaces nobody. Only an active session without
   * an EVSE; one that has its EVSE takes the connector and kind it still lacks.
   * Returns true when this event named the EVSE.
   */
  private async takeNamedPlace(
    tx: TransactionEventContext,
    sessionId: string,
    stage: 'updated' | 'ended',
  ): Promise<boolean> {
    const { payload, stationId, stationUuid } = tx;
    const connector = eventConnectorId(payload);
    let placed = false;
    if (eventEvseId(payload) > 0) {
      const evseUuid = await this.resolveNamedEvse(tx);
      if (evseUuid != null) {
        // Memoized: a rerun after the write committed still ends the others.
        placed = await tx.attempt.memo(`${stage}:evse`, async () => {
          const rows = await this.deps.sql`
            UPDATE charging_sessions cs
            SET evse_id = ${evseUuid},
                connector_id = COALESCE(cs.connector_id, (
                  SELECT c.id FROM connectors c
                  WHERE c.evse_id = ${evseUuid}
                    AND (c.connector_id = ${connector}
                      OR (SELECT count(*) FROM connectors c2 WHERE c2.evse_id = ${evseUuid}) = 1)
                  LIMIT 1
                )),
                updated_at = now()
            WHERE cs.id = ${sessionId} AND cs.status = 'active' AND cs.evse_id IS NULL
            RETURNING cs.id
          `;
          return rows.length > 0;
        });
      }
    }
    if (placed) {
      this.deps.logger.info(
        { sessionId, stationId, evseId: eventEvseId(payload), connectorId: connector },
        'The station named the EVSE of a running session',
      );
      if (stage === 'updated') await this.endOthersOnEvse(tx, sessionId);
    }
    if (placed || connector != null) {
      await tx.attempt.once(`${stage}:charging-kind`, () =>
        this.applyNamedConnector(sessionId, stationUuid, connector),
      );
    }
    if (placed && stage === 'updated') {
      await this.requestRecompute(stationId, 'session_evse_named');
      await this.markDepotPlanStale(
        await this.deps.lookups.resolveSiteId(stationUuid),
        'session_evse_named',
      );
      await this.clearStationWatch(stationUuid, sessionId);
    }
    return placed;
  }

  private async projectStarted(tx: TransactionEventContext): Promise<void> {
    const { payload, stationId, stationUuid, transactionId, triggerReason, timestamp } = tx;
    // For remote starts, link back to the session created by the portal/API
    // instead of creating a duplicate.
    // The connector the station reports for the transaction (1.6 connectorId,
    // 2.1 evse.connectorId). When it is missing or matches no connector, an
    // EVSE with a single connector uses that one. Applied in the insert and
    // the remote-start link.
    const reportedConnector = eventConnectorId(payload);
    const ocppEvseId = eventEvseId(payload);
    let sessionId: string | null = null;
    // The session already holding this transaction id when it has ended (H4).
    let endedHolder: { id: string; status: string } | null = null;
    // F01.FR.25: the first event after a RequestStartTransaction carries its
    // remoteStartId, which names the remote start it answers. Without one, a
    // remote start waiting on the EVSE of the transaction is linked; never
    // one on another EVSE or the newest of the station, so an operator start
    // on one EVSE never takes a portal start waiting on another, and two
    // portal starts answered in reverse order each link their own session.
    // The register at the start (1.6 meterStart, a 2.x Started that carries a
    // reading). Insert NULL when absent so the MeterValues handler captures the first energy
    // reading as meter_start. Inserting 0 here would defeat that guard and cause
    // energy_delivered_wh to be computed against the station's lifetime register.
    const meterStartVal = meterRegister(payload.meterStart);
    const clock = judgeStart(new Date(timestamp), tx.arrival);
    const remoteStartId = typeof payload.remoteStartId === 'number' ? payload.remoteStartId : null;
    const linkEvseUuid =
      triggerReason === 'RemoteStart' && remoteStartId == null && ocppEvseId > 0
        ? await this.deps.lookups.resolveEvseUuid(stationUuid, ocppEvseId)
        : null;
    if (triggerReason === 'RemoteStart' && (remoteStartId != null || linkEvseUuid != null)) {
      // Atomic pick-and-link in one statement so concurrent Started events
      // (different transactionIds, parallel projection queues) cannot both
      // claim the same pending row. Without FOR UPDATE SKIP LOCKED, two
      // simultaneous portal starts on the same station would both UPDATE
      // the same row and the second would orphan the first's linkage.
      // Only a transactionId new for the station links a session: a Started
      // the station sends again (a resend after a lost response, E13.FR.02,
      // or an offline replay, E04.FR.02) is the same transaction and falls
      // through to the insert, whose ON CONFLICT returns the session already
      // holding it. Only a remote start still waiting for its transaction
      // (no transaction_events row) is linked, so a session never moves to
      // another transaction.
      // With the clock of the station in one step: a reading of the same event is projected on
      // another lane, and would be judged by a clock that is not known yet.
      sessionId = await this.deps.sql.begin(async (transaction) => {
        const link = transaction as unknown as postgres.Sql;
        const linked = await link`
          WITH target AS (
            SELECT pending.id FROM charging_sessions pending
            WHERE pending.station_id = ${stationUuid}
              AND pending.remote_start_id IS NOT NULL
              AND (
                (${remoteStartId}::integer IS NOT NULL
                  AND pending.remote_start_id = ${remoteStartId})
                OR (${remoteStartId}::integer IS NULL
                  AND pending.evse_id = ${linkEvseUuid})
              )
              AND pending.status = 'active'
              AND NOT EXISTS (
                SELECT 1 FROM transaction_events te WHERE te.session_id = pending.id
              )
              AND NOT EXISTS (
                SELECT 1 FROM charging_sessions holder
                WHERE holder.station_id = ${stationUuid}
                  AND holder.transaction_id = ${transactionId}
              )
            ORDER BY pending.started_at DESC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          )
          UPDATE charging_sessions cs
          SET transaction_id = ${transactionId},
              meter_start = COALESCE(cs.meter_start, ${meterStartVal}::numeric),
              connector_id = COALESCE(cs.connector_id, (
                SELECT c.id FROM connectors c
                WHERE c.evse_id = cs.evse_id
                  AND (c.connector_id = ${reportedConnector}
                    OR (SELECT count(*) FROM connectors c2 WHERE c2.evse_id = cs.evse_id) = 1)
                LIMIT 1
              )),
              updated_at = now()
          FROM target
          WHERE cs.id = target.id
          RETURNING cs.id
        `;
        const id = (linked[0]?.id as string | undefined) ?? null;
        if (id != null) await setRemoteStartClock(link, id, new Date(timestamp), tx.arrival);
        return id;
      });
    }

    if (sessionId == null) {
      const newSessionId = generateId('session');
      const txEvseUuid = await this.resolveNamedEvse(tx);
      // Resolve the roaming-token state BEFORE the INSERT so is_roaming is
      // set atomically with row creation. Any consumer that reads the
      // session row between INSERT and a downstream UPDATE will see the
      // correct value. Driver/free-vend resolution still happens after
      // the insert because it has more side effects (token linkage,
      // payment gate).
      const earlyIdToken = payload.idToken as string | null;
      let initialIsRoaming = false;
      if (earlyIdToken != null) {
        try {
          // A token one connected partner owns at this station (its
          // START_SESSION, else its one valid pushed token): an ambiguous
          // uid starts no roaming session (resolveOcpiTokenOwner), nor does
          // a number of ours: an own RFID card or vehicle comes first, as in
          // Authorize.
          initialIsRoaming =
            (await isStartableOcpiToken(
              {
                stationOcppId: stationId,
                tokenUid: earlyIdToken,
                remoteStartId: startedRemoteStartId(payload),
              },
              this.deps.sql,
            )) && !(await ownVehicleDecides(readVehicleCapture(payload)));
        } catch (err) {
          // A lost connection goes to the projection retry: defaulting to
          // non-roaming would insert a roaming session the gate then stops.
          // A read outside a `once` step, so a rerun is safe. On the last
          // run it defaults as before: a session row the gate may stop is
          // safer than no session row for a transaction the station runs.
          if (pgConnectionErrorKind(err) != null && !tx.attempt.isLast) throw err;
          this.deps.logger.debug(
            { err, idToken: earlyIdToken },
            'OCPI external-token lookup failed; defaulting to non-roaming',
          );
          initialIsRoaming = false;
        }
      }
      // Atomic insert + capture: ON CONFLICT DO UPDATE with a no-op (touches
      // updated_at) lets RETURNING fire on both the insert and the conflict
      // path, eliminating the race window where a separate SELECT could
      // miss the row if a concurrent process (stale-session cleanup,
      // operator delete) removed it between INSERT and SELECT.
      // The session is billed in the company currency at its start.
      const initialCurrency = await getCompanyCurrency();
      const inserted = await this.deps.sql`
          INSERT INTO charging_sessions (id, station_id, site_id, evse_id, connector_id, transaction_id, status, started_at, clock_offset_ms, start_floor_at, start_received_at, start_live_at, judged_at, meter_start, is_roaming, currency)
          VALUES (${newSessionId}, ${stationUuid}, ${sessionSiteIdSql(this.deps.sql, stationUuid)}, ${txEvseUuid}, (
            SELECT c.id FROM connectors c
            WHERE c.evse_id = ${txEvseUuid}
              AND (c.connector_id = ${reportedConnector}
                OR (SELECT count(*) FROM connectors c2 WHERE c2.evse_id = ${txEvseUuid}) = 1)
            LIMIT 1
          ), ${transactionId}, 'active', ${startTime(tx)}, ${clock.offsetMs}, ${clock.floorAt?.toISOString() ?? null}, ${clock.startReceivedAt?.toISOString() ?? null}, ${clock.liveStartAt?.toISOString() ?? null}, ${clock.judgedAt.toISOString()}, ${meterStartVal}, ${initialIsRoaming}, ${initialCurrency})
          ON CONFLICT (station_id, transaction_id) DO UPDATE
            SET updated_at = CASE
              WHEN charging_sessions.status = 'active' THEN now()
              ELSE charging_sessions.updated_at
            END,
            meter_start = CASE
              WHEN charging_sessions.status = 'active'
                THEN COALESCE(charging_sessions.meter_start, EXCLUDED.meter_start)
              ELSE charging_sessions.meter_start
            END
          RETURNING id, status, (status <> 'active' OR ended_at IS NOT NULL) AS ended
        `;
      sessionId = getSessionId(inserted);
      const holder = inserted[0];
      endedHolder =
        holder?.ended === true
          ? { id: holder.id as string, status: holder.status as string }
          : null;
    }
    let gateFailure: { err: unknown } | null = null;
    if (sessionId != null && (await this.isResentEvent(tx, 'started'))) {
      // The first delivery ran the Started step: the session has its tariff
      // snapshot and gate decision, so a handler waiting to answer this
      // resend with the running cost or the ceiling goes on.
      this.state.projectionQueue.signal(sessionPricedKey(stationId, transactionId));
      this.state.projectionQueue.signal(sessionGatedKey(stationId, transactionId));
      return;
    }
    // Ended between the check of the id (`refuseReusedId`) and the insert: it is
    // never reopened for a new charge. The next event of the charge is refused.
    if (endedHolder != null) {
      this.deps.logger.warn(
        { stationId, transactionId, sessionId: endedHolder.id, sessionStatus: endedHolder.status },
        'Started for a session that ended meanwhile; not linked to it',
      );
      this.state.projectionQueue.signal(sessionPricedKey(stationId, transactionId));
      this.state.projectionQueue.signal(sessionGatedKey(stationId, transactionId));
      return;
    }
    if (sessionId != null) {
      // A rerun reuses what the first run resolved: the reservation it moved
      // to in_use and a guest it saw before TransactionStarted moved the guest
      // session to charging would otherwise read differently and stop the
      // session.
      const startedSessionId = sessionId;
      const started = await tx.attempt.memo('started:context', () =>
        this.resolveStartedSession(tx, startedSessionId),
      );
      gateFailure = await this.completeStartedSession(tx, started);
    }

    // Drain buffered out-of-order events for this transaction
    const buffered = this.state.txBuffer.drain(stationId, transactionId);
    for (const bufferedEvent of buffered) {
      void this.deps.eventBus.publish(bufferedEvent);
    }

    // Refresh station display with the in-progress transaction message.
    // Defer to the api-side listener so the renderer + push logic stays
    // in one place and we don't pull the renderer into the OCPP package.
    if (sessionId != null) {
      const startedChargingState = (payload.chargingState as string | undefined) ?? null;
      await this.publishTransactionScreen(tx, sessionId, 'started', startedChargingState);
    }

    if (gateFailure != null) throw gateFailure.err;
  }

  /**
   * The Started step up to the priced signal: supersede, EVSE state, the
   * transaction event row, free vend, driver, token, guest hold, vehicle,
   * tariff snapshot and reservation link.
   */
  private async resolveStartedSession(
    tx: TransactionEventContext,
    sessionId: string,
  ): Promise<StartedContext> {
    const {
      payload,
      stationId,
      stationUuid,
      transactionId,
      seqNo,
      triggerReason,
      timestamp,
      payloadJson,
    } = tx;
    await this.endOthersOnEvse(tx, sessionId);

    // Set connector to 'ev_connected' on transaction start (cable connected).
    // Only applies to OCPP 2.1 where the Started event carries
    // `chargingState: 'EVConnected'`. For OCPP 1.6 the StatusNotification
    // projection already wrote the correct fine-grained status (e.g.
    // 'charging') and this block must not overwrite it.
    // Skip when EVConnectTimeout: the EV was never actually connected.
    if (
      triggerReason !== 'EVConnectTimeout' &&
      !isOfflineEvent(payload) &&
      (payload.chargingState as string | undefined) === 'EVConnected'
    ) {
      const startEvseRows = await this.deps.sql`
            SELECT evse_id FROM charging_sessions WHERE id = ${sessionId}
          `;
      const startEvseUuid = startEvseRows[0]?.evse_id as string | null;
      if (startEvseUuid != null) {
        // Preserve operator-set terminal/disabled states. A faulted or
        // unavailable connector should not be reset to ev_connected just
        // because a session started on it; the operator wants the bad
        // state visible until they explicitly clear it.
        await applyEvseChargingState(this.deps.sql, startEvseUuid, 'ev_connected', timestamp);
        // Notify portal SSE: chargingState enrichment changes
        // connectors.status without sending a StatusNotification, so the
        // 'session.started' event below is not enough -- the portal SSE
        // forwarder only relays 'station.status'.
        const startStationStatusSiteId = await this.deps.lookups.resolveSiteId(stationUuid);
        await this.deps.notify.notifyChange(
          'station.status',
          stationUuid,
          startStationStatusSiteId,
        );
      }
    }

    // EVConnectTimeout: station timed out waiting for EV to connect after remote start
    if (triggerReason === 'EVConnectTimeout') {
      await this.deps.sql`
            UPDATE charging_sessions
            SET status = 'failed', stopped_reason = 'EVConnectTimeout', updated_at = now()
            WHERE id = ${sessionId}
          `;
      this.deps.logger.info(
        { stationId, transactionId, sessionId },
        'Session marked failed: EVConnectTimeout on Started',
      );
      await tx.attempt.once('started:reservation-fault', () =>
        this.deps.notify.auditLinkedReservationFault(sessionId, 'failed: EVConnectTimeout'),
      );
    }

    await tx.attempt.once('started:transaction-event', async () => {
      try {
        await this.deps.sql`
            INSERT INTO transaction_events (session_id, event_type, seq_no, timestamp, trigger_reason, payload, number_of_phases_used)
            VALUES (${sessionId}, 'started', ${seqNo}, ${timestamp}, ${triggerReason}, ${payloadJson}, ${tx.numberOfPhasesUsed})
            ON CONFLICT DO NOTHING
          `;
      } catch (txEvtErr: unknown) {
        // A statement that never reached the server goes to the projection
        // retry. One interrupted mid-statement may have committed, so the
        // projection is not retried: it continues to the gate (P11). A
        // committed row is never doubled: ON CONFLICT on the event identity.
        if (pgConnectionErrorKind(txEvtErr) === 'not-sent') throw txEvtErr;
        this.deps.logger.warn(
          { err: txEvtErr, sessionId, transactionId },
          'Failed to insert transaction_event (session may have been deleted)',
        );
      }
    });

    // Check if site has free-vend enabled (skip driver resolution and payment gate)
    const isFreeVend = await isSiteFreeVendEnabledByStation(stationId);

    // The vehicle id the start carried, stored on every session (free vend
    // included) so the operator and the driver see the vehicle.
    const vehicleCapture = readVehicleCapture(payload);
    if (vehicleCapture != null) {
      await recordSessionVehicleCapture(this.deps.sql, sessionId, vehicleCapture);
    }
    let autochargeVehicleId: string | null = null;

    let driverUuid: string | null = null;
    // Seed from the DB so a remote-start session (created by the API with
    // is_roaming already set) and a station-initiated session (where the
    // INSERT path resolved the OCPI token eagerly) both produce the
    // correct gate input. Without this, the in-memory flag could diverge
    // from the row a downstream consumer reads.
    const initialRoamRows = await this.deps.sql`
          SELECT is_roaming FROM charging_sessions WHERE id = ${sessionId}
        `;
    const isRoamingSession = initialRoamRows[0]?.is_roaming === true;
    let guestStatus: string | null = null;
    let guestHasHold = false;
    let guestEmail: string | null = null;
    let guestLanguage: string | null = null;
    let tokenLookup: StartedContext['tokenLookup'] = null;
    // The tariff snapshotted on the session (null: no tariff applies).
    let sessionTariff: TariffPriceSnapshot | null = null;

    if (isFreeVend) {
      // Mark session as free-vend and skip driver resolution + payment
      // gate. driver_id is preserved as-is: if the portal start endpoint
      // (authenticated or guest) inserted the row with a driverId, that
      // is a legitimate "who initiated this session" record and the
      // portal's per-driver session queries depend on it. Truly
      // anonymous free-vend starts (RFID-less plug-in) already have
      // driver_id IS NULL from the INSERT path.
      await this.deps.sql`
            UPDATE charging_sessions
            SET free_vend = true, updated_at = now()
            WHERE id = ${sessionId}
          `;
      // Nothing is billed: the running cost is a known zero from the start.
      await storeRunningCost(
        this.deps.sql,
        sessionId,
        chargedCostBreakdown(0, 0, await getCompanyTaxBasis()),
      );
    } else {
      // Resolve driver from idToken if not already set (e.g., RFID tap)
      const sessionRows = await this.deps
        .sql`SELECT driver_id FROM charging_sessions WHERE id = ${sessionId}`;
      driverUuid = sessionRows[0]?.driver_id as string | null;

      const idTokenValue = payload.idToken as string | null;

      // Always look up the token row when an idToken is present, so the
      // session gets linked to the matching driver_tokens entry even when
      // driver_id was pre-set by the API (e.g. portal-authenticated start).
      // The link is what powers the "Token" row on the session detail.
      if (idTokenValue != null) {
        // The station token rule Authorize matches by (`stationTokenCondition`).
        // A vehicle id the charger sends typed (2.x VIN, EVCCID, MacAddress)
        // links only a token of that type, so a card of another type with
        // the same value never takes over an Autocharge session. Other types
        // link by value: a 1.6 transaction event names ISO14443 for any idTag.
        const sentType = payload.tokenType as string | undefined;
        const tokenType = isVehicleIdType(sentType) ? sentType : undefined;
        const match = await findLinkableStationTokenMatch(idTokenValue, tokenType);
        if (match.ambiguous) {
          this.deps.logger.warn(
            { sessionId, stationId, idToken: idTokenValue },
            'Session token matches several cards that differ only in letter case; linking none',
          );
        }
        const tokenRows = match.tokens;
        // The Authorize precedence: a vehicle id the charger sent links a card
        // only of a driver of a vehicle holding it, or when no vehicle does,
        // so another driver's old card never takes the car's session.
        const owners =
          tokenRows.length > 0 &&
          vehicleCapture != null &&
          vehicleCapture.source !== 'additional_info'
            ? await findVehicleIdOwners(vehicleCapture)
            : [];
        const r = tokenRows.find((row) => cardMayAuthorizeVehicleId(row.driverId, owners));
        if (r != null) {
          tokenLookup = await this.linkDriverToken(sessionId, {
            id: r.id,
            driverId: r.driverId,
            fleetId: r.fleetId,
            prepaid: r.prepaidBalanceCents != null,
          });
        }
      }

      if (driverUuid == null) {
        // Token resolution chain: driver_tokens -> ocpi_external_tokens -> guest_sessions.
        // The OCPI branch is already resolved eagerly during the session
        // INSERT path and reflected on isRoamingSession; no need to
        // re-query ocpi_external_tokens here.
        if (tokenLookup?.driverId != null) {
          driverUuid = tokenLookup.driverId;
          await this.deps.sql`
                UPDATE charging_sessions SET driver_id = ${driverUuid}, updated_at = now()
                WHERE id = ${sessionId}
              `;
        }

        // Autocharge: the token is the vehicle id of a vehicle with
        // Autocharge on (features/autocharge.md). The same checks as the
        // authorize pipeline, from the database.
        if (driverUuid == null && tokenLookup == null && !isRoamingSession) {
          const autocharge = await tx.attempt.memo('started:autocharge', () =>
            resolveAutochargeVehicle(stationId, vehicleCapture),
          );
          if (autocharge != null) {
            await linkAutochargeSession(this.deps.sql, sessionId, autocharge);
            driverUuid = autocharge.driverId;
            autochargeVehicleId = autocharge.vehicleId;
          }
        }

        // If still unresolved and idToken present, check guest sessions
        if (driverUuid == null && !isRoamingSession && idTokenValue != null) {
          const guest = await this.linkGuestSession(sessionId, stationId, idTokenValue);
          if (guest != null) {
            guestStatus = guest.status;
            guestHasHold = guest.hasHold;
            guestEmail = guest.email;
            guestLanguage = guest.language;
          }
        }
      }

      // Auto-link the driver's most recent vehicle to this session so the
      // portal session detail page shows estimated miles without prompting.
      // The driver can override later via PATCH /v1/portal/sessions/:id/vehicle.
      // The driver's vehicle with the captured id wins over the last one; an
      // Autocharge session keeps the vehicle that authorized it.
      if (driverUuid != null && autochargeVehicleId == null) {
        await this.linkLastVehicle(sessionId, driverUuid);
        if (vehicleCapture != null) {
          await linkCapturedVehicle(this.deps.sql, sessionId, driverUuid, vehicleCapture);
        }
      }

      // Resolve the tariff for this station and snapshot its prices and the
      // company tax basis on the session, with the first tariff segment.
      // The session is priced from these snapshots only (issue #33). The
      // payment gate decides free or paid from this same tariff. A rerun
      // keeps the tariff it resolved first; the snapshot UPDATE repeats
      // safely, and the first segment is opened once. The tariff is the one
      // that applied when the transaction started (the event timestamp, at
      // most now: a station clock ahead of the CSMS never selects a future
      // tariff), so a Started replayed from an offline queue is priced from
      // its own start (finding B5).
      const tariffDriverUuid = driverUuid;
      // A fleet card no member holds is priced by its fleet's pricing group.
      const tariffFleetUuid = driverUuid == null ? (tokenLookup?.fleetCardFleetId ?? null) : null;
      const startedAt = startTime(tx);
      const tariffAt = eventTimeAtMostNow(startedAt);
      // The charging kind from the session's EVSE (or the named connector of
      // a mixed EVSE); unknown resolves the Both tariffs only (D-E).
      const chargingKind = await tx.attempt.memo('started:charging-kind', () =>
        stampSessionChargingKind(this.deps.sql, sessionId),
      );
      const tariff = await tx.attempt.memo('started:tariff', () =>
        resolveStationTariff(
          {
            stationUuid,
            driverUuid: tariffDriverUuid,
            fleetUuid: tariffFleetUuid,
            at: tariffAt,
            chargingKind,
          },
          this.deps.sql,
        ),
      );
      sessionTariff = tariff;
      if (tariff != null) {
        await snapshotSessionTariff(this.deps.sql, sessionId, tariff, await getCompanyTaxBasis());
        await tx.attempt.once('started:tariff-segment', async () => {
          try {
            await openFirstTariffSegment(this.deps.sql, sessionId, tariff, startedAt);
          } catch (err) {
            // An interrupted INSERT may have committed and is not retried:
            // escaping would skip the payment gate (P11), so it warns and
            // goes on, as the transaction event insert does. A statement that
            // never reached the server goes to the retry.
            if (pgConnectionErrorKind(err) !== 'interrupted') throw err;
            this.deps.logger.warn(
              { err, sessionId, transactionId },
              'First tariff segment insert interrupted; continuing to the payment gate',
            );
          }
        });
        // A station with AC and DC EVSEs got the Authorize tariff before the
        // EVSE was known (evseKind elements, or none when it takes no
        // conditions, D-D): it now gets the session's own tariff (I11).
        // Fail-open inside; billing follows the snapshot.
        await tx.attempt.once('started:kind-tariff', async () => {
          if (await stationHasSeveralKinds(this.deps.sql, stationUuid)) {
            await sendSessionTariffChange(this.deps.sql, this.deps.pubsub, {
              sessionId,
              at: tariffAt,
              energyWh: 0,
            });
          }
        });
      }
    }

    const linkedReservationId = await this.linkHold(
      tx,
      sessionId,
      !isFreeVend &&
        payload.idToken == null &&
        driverUuid == null &&
        !isRoamingSession &&
        guestStatus == null,
    );

    return {
      sessionId,
      isFreeVend,
      driverUuid,
      isRoamingSession,
      guestStatus,
      guestHasHold,
      guestEmail,
      guestLanguage,
      tokenLookup,
      sessionTariff,
      linkedReservationId,
      autochargeVehicleId,
    };
  }

  /**
   * Links a session to its driver token (`token_id`). A prepaid token's credit
   * is the most the session may cost (C17.FR.03): it is the session's cost
   * ceiling, like a guest's card hold, stamped before the first running cost
   * so the cost assembly never bills more than the credit (P4). A session
   * without credit is stopped by the payment gate. Repeats safely: the
   * reservation leaves the session's own ceiling out.
   */
  private async linkDriverToken(
    sessionId: string,
    token: { id: string; driverId: string | null; fleetId: string | null; prepaid: boolean },
  ): Promise<NonNullable<StartedContext['tokenLookup']>> {
    // A fleet card is billed to its fleet, whoever holds it, never from a balance.
    const fleetCardFleetId = token.fleetId;
    if (token.prepaid && fleetCardFleetId == null) {
      const prepaidCreditCents = await this.linkPrepaidToken(sessionId, token.id);
      return { id: token.id, driverId: token.driverId, fleetCardFleetId, prepaidCreditCents };
    }
    await this.deps.sql`
      UPDATE charging_sessions
      SET token_id = ${token.id}, updated_at = now()
      WHERE id = ${sessionId}
    `;
    return { id: token.id, driverId: token.driverId, fleetCardFleetId, prepaidCreditCents: null };
  }

  /**
   * The guest checkout or ad hoc payment of the session's idToken, or null.
   * The guest's card authorization is the ceiling for the cost (OCPP 2.1 C25
   * step 9): a guest has no saved card for a top-up. A lower maxCost the guest
   * chose (C25.FR.06) is the ceiling instead (finding J5): the 2.1 station got
   * it as transactionLimit.maxCost (findAdHocTransactionLimit), and the CSMS
   * stops a 1.6 transaction at it. Stamped now, before the first running cost,
   * so the cost assembly never bills more than the ceiling (P4). Repeats
   * safely.
   *
   * The token matches only a guest checkout of this station (finding G6).
   * The guest session is linked to the charging session and its hold
   * recorded here, eagerly (finding G1, P4): the worker's link job is the
   * backstop, so a lost or late job never leaves a hold the end cannot
   * capture. The link is fail-open (P9): the worker and the finalization
   * link again. A guest already linked to this session (an earlier attempt,
   * or the worker) reports `payment_authorized`, so a rerun of the gate
   * never stops it.
   */
  private async linkGuestSession(
    sessionId: string,
    stationId: string,
    idToken: string,
  ): Promise<{
    status: string;
    hasHold: boolean;
    email: string | null;
    language: string | null;
  } | null> {
    const guestRows = await this.deps.sql`
      SELECT g.id, g.status, g.guest_email, g.language, g.pre_auth_amount_cents,
             g.provider_payment_id, g.payment_terminal, g.max_cost_cents, g.charging_session_id,
             ptx.state AS terminal_state, ptx.authorized_cents AS terminal_authorized_cents
      FROM guest_sessions g
      LEFT JOIN payment_terminal_transactions ptx ON ptx.guest_session_id = g.id
      WHERE g.session_token = ${idToken} AND g.station_ocpp_id = ${stationId}
      LIMIT 1
    `;
    const guest = guestRows[0];
    if (guest == null) return null;
    const storedStatus = guest.status as string;
    const linkedHere =
      storedStatus === 'charging' && (guest.charging_session_id as string | null) === sessionId;
    const status = linkedHere ? 'payment_authorized' : storedStatus;
    const holdCents = guest.pre_auth_amount_cents as number | null;
    const maxCostCents = guest.max_cost_cents as number | null;
    // A CSMS payment terminal hold (features/payment-terminals.md): the
    // authorized amount is the ceiling, and it holds money only while the
    // terminal transaction is authorized. A third-party kiosk row
    // (POST /v1/ad-hoc-payments) has no terminal transaction and settles itself.
    const terminalState = (guest.terminal_state as string | null) ?? null;
    const terminalAuthorizedCents = (guest.terminal_authorized_cents as number | null) ?? null;
    const terminalHeld = terminalState === 'authorized' && terminalAuthorizedCents != null;
    if (
      holdCents != null &&
      guest.provider_payment_id != null &&
      (storedStatus === 'payment_authorized' || storedStatus === 'charging')
    ) {
      const ceilingCents = maxCostCents != null ? Math.min(holdCents, maxCostCents) : holdCents;
      await this.deps.sql`
        UPDATE charging_sessions
        SET cost_ceiling_cents = ${ceilingCents}, updated_at = now()
        WHERE id = ${sessionId}
      `;
    }
    if (terminalHeld && (storedStatus === 'payment_authorized' || storedStatus === 'charging')) {
      const ceilingCents =
        maxCostCents != null
          ? Math.min(terminalAuthorizedCents, maxCostCents)
          : terminalAuthorizedCents;
      await this.deps.sql`
        UPDATE charging_sessions
        SET cost_ceiling_cents = ${ceilingCents}, updated_at = now()
        WHERE id = ${sessionId}
      `;
      try {
        await linkTerminalSession(guest.id as number, sessionId);
      } catch (err: unknown) {
        this.deps.logger.warn(
          { err, sessionId },
          'Failed to link the terminal payment at the start; the settlement links it',
        );
      }
    }
    if (status === 'payment_authorized') {
      try {
        await linkGuestSessionToCharging(
          { token: idToken, stationOcppId: stationId, sessionId },
          withPaymentActor(this.deps.payments, { actor: 'ocpp', actorLabel: 'guest-link' }),
        );
      } catch (err: unknown) {
        this.deps.logger.warn(
          { err, sessionId, stationId },
          'Failed to link the guest session at the start; the worker links it',
        );
      }
    }
    return {
      status,
      // A card hold, or the authorization of a payment terminal (ad hoc
      // payment): a third-party kiosk settles the session itself; a CSMS
      // terminal holds money only while its transaction is authorized.
      hasHold:
        guest.provider_payment_id != null ||
        (guest.payment_terminal === true && (terminalState == null || terminalHeld)),
      email: (guest.guest_email as string | null) ?? null,
      language: (guest.language as string | null | undefined) ?? null,
    };
  }

  /**
   * Tells the guest session service the transaction started with this
   * idToken, so the worker's guest link (handleGuestSessionEvent in
   * @evtivity/payments) links the guest checkout when the eager link above
   * did not (free vend, a failed link). Once per event; fail-open.
   */
  private async publishGuestTransactionStarted(
    tx: TransactionEventContext,
    sessionId: string,
    idToken: string,
    stage: 'started' | 'updated' | 'ended',
  ): Promise<void> {
    await tx.attempt.once(`${stage}:csms-transaction-started`, async () => {
      try {
        await this.deps.pubsub.publish(
          'csms_events',
          JSON.stringify({
            type: 'TransactionStarted',
            sessionId,
            stationId: tx.stationId,
            transactionId: tx.transactionId,
            idToken: {
              idToken,
              type: (tx.payload.tokenType as string | undefined) ?? 'ISO14443',
            },
          }),
        );
      } catch (err) {
        this.deps.logger.debug({ err, sessionId }, 'Guest session SSE publish failed; continuing');
      }
    });
  }

  /**
   * Asks for a load management recompute of the station's site. Never throws
   * (the periodic cycle covers a lost request).
   */
  private async requestRecompute(stationOcppId: string, trigger: string): Promise<void> {
    try {
      await requestLoadManagementRecompute(this.deps.sql, { stationOcppId }, trigger);
    } catch (err) {
      this.deps.logger.warn(
        { err, stationId: stationOcppId, trigger },
        'Asking for a load management recompute failed, the periodic cycle covers it',
      );
    }
  }

  /**
   * Tells a departure-aware site's depot plan to replan on the next load
   * management cycle: a session started or ended there, or got its vehicle.
   * Never throws (a missed mark is healed by the next slot boundary).
   */
  private async markDepotPlanStale(siteId: string | null, trigger: string): Promise<void> {
    if (siteId == null) return;
    await markSitePlanStale(siteId, trigger, this.deps.logger, { departureAwareOnly: true });
  }

  /**
   * Links the session's vehicle when no vehicle id was captured: the card's
   * vehicle, else a depot driver's only vehicle, else the driver's most recent
   * vehicle (`linkSessionVehicle`). The driver can change it later. Repeats
   * safely.
   */
  private async linkLastVehicle(sessionId: string, driverId: string): Promise<void> {
    await linkSessionVehicle(this.deps.sql, sessionId, driverId);
  }

  /** The prices the session was snapshotted with, null without a tariff. */
  private async sessionTariff(sessionId: string): Promise<TariffPriceSnapshot | null> {
    const pricing = await loadSessionPricing(this.deps.sql, sessionId);
    if (pricing?.tariffId == null) return null;
    return {
      id: pricing.tariffId,
      ...pricing.tariff,
      maxCurrentA: pricing.tariffMaxCurrentA,
      loadPriority: pricing.tariffLoadPriority,
    };
  }

  /**
   * The starter of a session as a later event names it: the first idToken with
   * its driver, reservation and payment gate, else a reservation that this event
   * can link now (its id, or a hold of the EVSE it just named). Returns a gate
   * failure for the caller to rethrow.
   */
  private async takeLateStarter(
    tx: TransactionEventContext,
    sessionId: string,
    stage: 'updated' | 'ended',
    placed: boolean,
  ): Promise<{ err: unknown } | null> {
    const first = await this.linkFirstPresentedToken(tx, sessionId, stage);
    if (first != null) return first.gateFailure;
    if (!placed && typeof tx.payload.reservationId !== 'number') return null;
    const linked = await this.linkHold(tx, sessionId, await this.awaitsToken(tx, sessionId));
    if (linked == null) return null;
    // The gate ran without the reservation. `reserved` decides one thing in it: a
    // tariff whose only price is the reservation fee is free without it. Such a
    // session now has a price, so the gate runs again with the facts of now.
    // On every other tariff the first decision holds.
    const tariff = await this.sessionTariff(sessionId);
    if (tariff == null) return null;
    // The reservation fee that is billed is the booked one, not the tariff's of now.
    const billed = await withBookedReservationFee(this.deps.sql, sessionId, tariff);
    if (!isTariffFree(billed) || isTariffFree(billed, { reserved: true })) return null;
    try {
      await tx.attempt.memo(`${stage}:reserved-gate`, () =>
        runSegmentPaymentGate(this.deps, sessionId, tariff, {
          transactionEnded: stage === 'ended',
        }),
      );
    } catch (err: unknown) {
      return { err };
    }
    return null;
  }

  /**
   * Links the idToken a 2.1 station presents first after the transaction
   * started (E02.FR.01, E03.FR.01: cable plugged in first with TxStartPoint
   * EVConnected, so Started carried no idToken) the way the Started
   * projection resolves one (driver token, then OCPI roaming token, then guest
   * checkout): the driver token and driver, a prepaid token's reserved credit
   * as the cost ceiling (`linkPrepaidToken`, under the token row lock), the
   * driver's last vehicle and station watch, the session.Started notice
   * (Updated only: on Ended the transaction is already over), a roaming
   * session's OCPI link, a guest's ceiling and guest link, and the payment
   * gate for the token (an unknown token is stopped as anonymous, as at
   * Started). Runs only for the sessions the Started gate left waiting: an
   * active, unclaimed, non-free-vend session without a token or roaming flag
   * none of whose earlier events carried an idToken or a remoteStartId or was
   * a RemoteStart, either without a driver (resolved from the idToken) or
   * taken over by a portal remote start (F01: driver and remote_start_id set
   * by the portal start route, linked by the idToken or the matching
   * remoteStartId of the event after the RequestStartTransaction). So a
   * session started with a token (every OCPP 1.6 session: StartTransaction
   * requires the idTag, and StopTransaction's idTag is who stopped it), a
   * remote start linked at Started, and a repeated idToken change nothing. A
   * linked driver's own tariff reprices the session from its start before the
   * gate (repriceSessionForDriver). The read is memoized and comes before this event's
   * transaction_events row, so a rerun links the same token again (each write
   * repeats safely) and keeps the first gate decision. Returns null when the
   * event presents no first token, else the gate failure, if any.
   */
  private async linkFirstPresentedToken(
    tx: TransactionEventContext,
    sessionId: string,
    stage: 'updated' | 'ended',
  ): Promise<{ gateFailure: { err: unknown } | null } | null> {
    const idTokenValue = getString(tx.payload, 'idToken');
    const remoteStartId =
      typeof tx.payload.remoteStartId === 'number' ? tx.payload.remoteStartId : null;
    if (idTokenValue == null && remoteStartId == null) return null;
    // A vehicle id first sent after the start (or one Started lacked) is
    // stored on the session; a session that already has one keeps it.
    const vehicleCapture = readVehicleCapture(tx.payload);
    if (vehicleCapture != null) {
      await recordSessionVehicleCapture(this.deps.sql, sessionId, vehicleCapture);
    }
    const pending = await tx.attempt.memo(`${stage}:first-token`, async () => {
      // Two kinds of waiting session: one the station started without any
      // driver (resolved from the idToken), and one a portal remote start
      // took over while it waited (driver and remote_start_id set by the
      // portal start route, F01: linked by the idToken or the remoteStartId
      // of the event after the RequestStartTransaction). A session whose
      // Started was a remote start, and every session an earlier event
      // carried an idToken or a remoteStartId for, is never linked here.
      const [row] = await this.deps.sql`
        SELECT cs.reservation_id, cs.started_at,
               cs.driver_id AS remote_start_driver_id,
               -- A token one connected partner owns at this station starts a
               -- roaming session; the same rule as isStartableOcpiToken
               -- (@evtivity/database ocpi-token-owner.ts), inline so the
               -- step stays one statement.
               cs.driver_id IS NULL
               AND EXISTS (
                 SELECT 1 FROM settings WHERE key = 'roaming.enabled' AND value = 'true'::jsonb)
               AND NOT EXISTS (
                 SELECT 1 FROM driver_tokens WHERE lower(id_token) = lower(${idTokenValue}))
               AND NOT EXISTS (SELECT 1 FROM drivers WHERE id = ${idTokenValue})
               AND COALESCE(
                 (SELECT COALESCE(ot.is_valid, (oc.token_data->>'valid') IS DISTINCT FROM 'false')
                  FROM ocpi_commands oc
                  JOIN ocpi_partners op ON op.id = oc.partner_id AND op.status = 'connected'
                    AND op.approved_roles ?| array['EMSP', 'HUB']
                  LEFT JOIN ocpi_external_tokens ot
                    ON ot.partner_id = oc.partner_id AND ot.uid = oc.token_uid
                  WHERE oc.command_type = 'START_SESSION'
                    AND oc.station_id = ${tx.stationId}
                    AND lower(oc.token_uid) = lower(${idTokenValue})
                    AND oc.charging_session_id IS NULL
                    AND oc.created_at > now() - make_interval(mins => ${OCPI_START_CONTEXT_MINUTES})
                  ORDER BY (oc.remote_start_id IS NOT DISTINCT FROM ${remoteStartId}::integer) DESC,
                           (oc.token_uid = ${idTokenValue}) DESC, oc.created_at DESC
                  LIMIT 1),
                 (SELECT count(*) = 1
                  FROM ocpi_external_tokens ot
                  JOIN ocpi_partners op ON op.id = ot.partner_id AND op.status = 'connected'
                    AND op.approved_roles ?| array['EMSP', 'HUB']
                  WHERE ot.is_valid AND ot.whitelist <> 'NEVER'
                    AND (ot.uid = ${idTokenValue} OR (lower(ot.uid) = lower(${idTokenValue}) AND NOT EXISTS (
         SELECT 1 FROM ocpi_external_tokens e
         JOIN ocpi_partners ep ON ep.id = e.partner_id AND ep.status = 'connected'
           AND ep.approved_roles ?| array['EMSP', 'HUB']
         WHERE e.uid = ${idTokenValue})))),
                 false
               ) AS roaming
        FROM charging_sessions cs
        WHERE cs.id = ${sessionId}
          AND cs.status = 'active'
          AND cs.stopped_reason IS NULL
          AND cs.token_id IS NULL
          AND NOT cs.free_vend
          AND NOT cs.is_roaming
          AND (
            (cs.driver_id IS NULL AND cs.remote_start_id IS NULL
              AND ${idTokenValue}::text IS NOT NULL)
            OR (cs.driver_id IS NOT NULL AND cs.remote_start_id IS NOT NULL
              AND (${remoteStartId}::integer IS NULL OR cs.remote_start_id = ${remoteStartId}))
          )
          AND NOT EXISTS (
            SELECT 1 FROM transaction_events te
            WHERE te.session_id = cs.id
              AND (te.payload->>'idToken' IS NOT NULL
                OR te.payload->>'remoteStartId' IS NOT NULL
                OR te.trigger_reason = 'RemoteStart')
          )
        LIMIT 1
      `;
      if (row == null) return null;
      const remoteStartDriverId = (row.remote_start_driver_id as string | null) ?? null;
      // The station token rule Authorize matches by: case-insensitive card
      // ids, the exact spelling first, none for an ambiguous case variant.
      const match =
        remoteStartDriverId == null && idTokenValue != null
          ? await findLinkableStationTokenMatch(idTokenValue)
          : null;
      if (match?.ambiguous === true) {
        this.deps.logger.warn(
          { sessionId, stationId: tx.stationId, idToken: idTokenValue },
          'Session token matches several cards that differ only in letter case; linking none',
        );
      }
      const card = match?.tokens[0];
      return {
        reserved: row.reservation_id != null,
        startedAt: new Date(row.started_at as string | Date).toISOString(),
        remoteStartDriverId,
        token:
          card != null
            ? {
                id: card.id,
                driverId: card.driverId,
                fleetId: card.fleetId,
                prepaid: card.prepaidBalanceCents != null,
              }
            : null,
        roaming: row.roaming === true && !(await ownVehicleDecides(vehicleCapture)),
      };
    });
    if (pending == null) return null;

    const { stationId, stationUuid, transactionId } = tx;
    // The resolution chain of the Started step: driver_tokens ->
    // ocpi_external_tokens -> guest_sessions. A portal remote start already
    // names its driver (its idToken is the Central driver id).
    let tokenLookup: StartedContext['tokenLookup'] = null;
    let driverUuid: string | null = null;
    let isRoaming = false;
    let guest: {
      status: string;
      hasHold: boolean;
      email: string | null;
      language: string | null;
    } | null = null;
    let autochargeVehicleId: string | null = null;
    const autocharge =
      pending.remoteStartDriverId == null && pending.token == null
        ? await tx.attempt.memo(`${stage}:autocharge`, () =>
            resolveAutochargeVehicle(stationId, vehicleCapture),
          )
        : null;
    if (pending.remoteStartDriverId != null) {
      driverUuid = pending.remoteStartDriverId;
    } else if (autocharge != null) {
      // Autocharge (features/autocharge.md): the vehicle authorizes the
      // session as its driver.
      await linkAutochargeSession(this.deps.sql, sessionId, autocharge);
      driverUuid = autocharge.driverId;
      autochargeVehicleId = autocharge.vehicleId;
    } else if (pending.token != null) {
      tokenLookup = await this.linkDriverToken(sessionId, pending.token);
      if (tokenLookup.driverId != null) {
        driverUuid = tokenLookup.driverId;
        await this.deps.sql`
          UPDATE charging_sessions SET driver_id = ${driverUuid}, updated_at = now()
          WHERE id = ${sessionId}
        `;
      }
    } else if (pending.roaming && idTokenValue != null) {
      isRoaming = true;
      await this.deps.sql`
        UPDATE charging_sessions SET is_roaming = true, updated_at = now()
        WHERE id = ${sessionId}
      `;
      await this.deps.notify.linkCpoRoamingSession(
        sessionId,
        idTokenValue,
        remoteStartId,
        tx.attempt.isLast,
      );
    } else if (idTokenValue != null) {
      guest = await this.linkGuestSession(sessionId, stationId, idTokenValue);
    }
    if (driverUuid == null && !isRoaming && idTokenValue != null) {
      await this.publishGuestTransactionStarted(tx, sessionId, idTokenValue, stage);
    }
    this.deps.logger.info(
      {
        sessionId,
        stationId,
        transactionId,
        tokenId: tokenLookup?.id ?? null,
        remoteStart: pending.remoteStartDriverId != null,
        stage,
      },
      'Linked the idToken first presented after the transaction started',
    );

    const siteId = await this.deps.lookups.resolveSiteId(stationUuid);
    if (driverUuid == null && tokenLookup?.fleetCardFleetId != null) {
      // A fleet card no member holds: its fleet's pricing group prices the
      // session from its start, as for a driver linked after the start.
      await repriceSessionForDriver(this.deps.sql, {
        sessionId,
        stationUuid,
        driverUuid: null,
        fleetUuid: tokenLookup.fleetCardFleetId,
        basis: await getCompanyTaxBasis(),
      });
    }
    if (driverUuid != null) {
      // The session was snapshotted at Started without a driver: the tariff
      // of the driver (driver or fleet pricing group) prices it from its
      // start, before the gate decides free or paid from it. Repeats safely.
      await repriceSessionForDriver(this.deps.sql, {
        sessionId,
        stationUuid,
        driverUuid,
        basis: await getCompanyTaxBasis(),
      });
      if (autochargeVehicleId == null) {
        await this.linkLastVehicle(sessionId, driverUuid);
        if (vehicleCapture != null) {
          await linkCapturedVehicle(this.deps.sql, sessionId, driverUuid, vehicleCapture);
        }
      }
      await this.markDepotPlanStale(siteId, 'vehicle_linked');
      await this.clearStationWatch(stationUuid, sessionId);
      if (stage === 'updated') {
        const driverIdForNotify = driverUuid;
        const noticeVehicleId = autochargeVehicleId;
        const siteName = await this.deps.lookups.resolveSiteName(stationUuid);
        await tx.attempt.once(`${stage}:session-started-notification`, async () => {
          const variables = {
            siteName: siteName ?? '',
            stationId,
            transactionId,
            startedAt: pending.startedAt,
          };
          if (noticeVehicleId != null) {
            await dispatchDriverNotification(
              this.deps.sql,
              'session.AutochargeStarted',
              driverIdForNotify,
              {
                ...variables,
                ...(await autochargeNoticeVariables(this.deps.sql, noticeVehicleId)),
              },
              ALL_TEMPLATES_DIRS,
              this.deps.pubsub,
              { sms: false },
            );
            return;
          }
          await dispatchDriverNotification(
            this.deps.sql,
            'session.Started',
            driverIdForNotify,
            variables,
            ALL_TEMPLATES_DIRS,
            this.deps.pubsub,
          );
        });
      }
    }

    // The hold of the driver just linked, before the gate reads it.
    const linkedReservationId = await this.linkHold(tx, sessionId, false);

    // The gate decides from the session's tariff snapshot (the driver's, when
    // repriced above).
    const sessionTariff = await this.sessionTariff(sessionId);
    try {
      await tx.attempt.memo(`${stage}:gate`, () =>
        runPaymentGate(this.deps, {
          sessionId,
          transactionId,
          driverId: driverUuid,
          stationDbId: stationUuid,
          ocppStationId: stationId,
          siteId: siteId ?? null,
          isRoaming,
          idToken: idTokenValue ?? undefined,
          guestStatus: guest?.status ?? null,
          guestHasHold: guest?.hasHold ?? false,
          guestEmail: guest?.email ?? null,
          guestLanguage: guest?.language ?? null,
          fleetCardFleetId: tokenLookup?.fleetCardFleetId ?? null,
          tokenId: tokenLookup?.id ?? null,
          prepaidBalanceCents: tokenLookup?.prepaidCreditCents ?? null,
          reserved: pending.reserved || linkedReservationId != null,
          sessionTariff,
          transactionEnded: stage === 'ended',
          startRefused: getString(tx.payload, 'startRefusal') === 'no_credit',
        }),
      );
    } catch (err: unknown) {
      return { gateFailure: { err } };
    }
    return { gateFailure: null };
  }

  /**
   * A 2.1 session that started without an idToken (cable plugged in first,
   * E02) and is charging although no event authorized it (a station with
   * authorization disabled, or one that ignores the CSMS answer): nobody pays
   * for it, so the payment gate stops it as anonymous (`AnonymousSession`,
   * the station message `unauthorized`). The `stopped_reason` claim makes it
   * once per session; the Ended COALESCE keeps the reason. A driver, guest,
   * roaming or free vend session, and one an event carried an idToken for,
   * is never claimed.
   */
  private async stopUnauthorizedSession(
    tx: TransactionEventContext,
    sessionId: string,
    stage: 'started' | 'updated',
  ): Promise<{ err: unknown } | null> {
    const claimed = await tx.attempt.once(
      `${stage}:unauthorized-claim`,
      () => this.deps.sql`
        UPDATE charging_sessions cs
        SET stopped_reason = 'AnonymousSession', updated_at = now()
        WHERE cs.id = ${sessionId}
          AND cs.status = 'active'
          AND cs.stopped_reason IS NULL
          AND cs.token_id IS NULL
          AND cs.driver_id IS NULL
          AND NOT cs.is_roaming
          AND NOT cs.free_vend
          AND NOT EXISTS (
            SELECT 1 FROM transaction_events te
            WHERE te.session_id = cs.id AND te.payload->>'idToken' IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM guest_sessions g WHERE g.charging_session_id = cs.id
          )
        RETURNING cs.id
      `,
    );
    if (claimed.length === 0) return null;
    const siteId = await this.deps.lookups.resolveSiteId(tx.stationUuid);
    try {
      await tx.attempt.memo(`${stage}:unauthorized-gate`, () =>
        runPaymentGate(this.deps, {
          sessionId,
          transactionId: tx.transactionId,
          driverId: null,
          stationDbId: tx.stationUuid,
          ocppStationId: tx.stationId,
          siteId: siteId ?? null,
          isRoaming: false,
          idToken: undefined,
          guestStatus: null,
          guestEmail: null,
          prepaidBalanceCents: null,
          reserved: false,
          sessionTariff: null,
        }),
      );
    } catch (err: unknown) {
      return { err };
    }
    return null;
  }

  /**
   * Links a session to its prepaid token and stamps the credit it may spend as
   * its cost ceiling (C17.FR.03): the balance minus what the token's other
   * sessions may still take from it, never below zero. Those are the active
   * sessions (their ceiling, else their running cost) and the ended ones not
   * yet settled (their final cost): the Ended projection completes a session
   * before the settlement debits it. A session the CSMS gave up ending
   * (EndRequestFailed, faulted at cost 0) reserves its ceiling, else its
   * running cost, until it is re-billed, with no time limit: the re-bill
   * debits it later. The token row lock serializes sessions of
   * one token that start at once, and the settlement's debit waits for it, so
   * the ceilings never add up to more than the balance. The ceiling is fixed
   * here: a balance edit during the session applies to the next one. Returns
   * null, linking without a ceiling, when the token is no longer prepaid.
   */
  private async linkPrepaidToken(sessionId: string, tokenId: string): Promise<number | null> {
    const companyCurrency = await getCompanyCurrency();
    return this.deps.sql.begin(async (sql) => {
      const tokenRows = await sql`
        SELECT prepaid_balance_cents FROM driver_tokens WHERE id = ${tokenId} FOR UPDATE
      `;
      const balance = tokenRows[0]?.prepaid_balance_cents as number | string | null | undefined;
      if (balance == null) {
        await sql`
          UPDATE charging_sessions SET token_id = ${tokenId}, updated_at = now()
          WHERE id = ${sessionId}
        `;
        return null;
      }
      // An ended session counts until its debit (a payment_records row), for
      // at most UNSETTLED_RESERVATION_HOURS: the settlement runs right
      // after the Ended projection and retries for minutes, so an older
      // unsettled session failed for good and is reconciled by hand instead
      // of holding the credit forever. Only company-currency sessions are
      // debited. A session the CSMS gave up ending (EndRequestFailed) is
      // faulted with its cost zeroed but stays re-billable (the re-bill's
      // eligibility: rebill_status not billed or manual, not free vend, a
      // tariff), so it reserves its ceiling, else its running cost, with no
      // time limit: the re-bill debits it whenever the operator runs it.
      const reservedRows = await sql`
        SELECT COALESCE(SUM(
                 CASE WHEN o.status = 'active' OR o.rebillable
                      THEN COALESCE(o.cost_ceiling_cents, o.current_cost_cents, 0)
                      ELSE COALESCE(o.final_cost_cents, o.cost_ceiling_cents,
                                    o.current_cost_cents, 0)
                 END), 0)::integer AS reserved_cents
        FROM (
          SELECT cs.status, cs.ended_at, cs.cost_ceiling_cents, cs.current_cost_cents,
                 cs.final_cost_cents,
                 upper(cs.currency) = ${companyCurrency}
                   AND NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id)
                   AS unsettled,
                 cs.status = 'faulted'
                   AND cs.stopped_reason = ${SESSION_END_FAILED_REASON}
                   AND (cs.rebill_status IS NULL OR cs.rebill_status = 'in_progress')
                   AND NOT cs.free_vend
                   AND cs.tariff_id IS NOT NULL
                   AS rebillable
          FROM charging_sessions cs
          WHERE cs.token_id = ${tokenId}
            AND cs.id <> ${sessionId}
        ) o
        WHERE o.status = 'active'
          OR (o.unsettled AND o.rebillable)
          OR (
            o.unsettled
            AND o.ended_at > now() - make_interval(hours => ${UNSETTLED_RESERVATION_HOURS})
          )
      `;
      const creditCents = Math.max(
        Number(balance) - Number(reservedRows[0]?.reserved_cents ?? 0),
        0,
      );
      await sql`
        UPDATE charging_sessions
        SET token_id = ${tokenId}, cost_ceiling_cents = ${creditCents}, updated_at = now()
        WHERE id = ${sessionId}
      `;
      return creditCents;
    });
  }

  /**
   * The Started step from the priced signal on: notifications, the payment
   * gate and the station-watch clear. Returns a gate failure for the caller
   * to rethrow after the buffer drain and the station screen.
   */
  private async completeStartedSession(
    tx: TransactionEventContext,
    started: StartedContext,
  ): Promise<{ err: unknown } | null> {
    const { payload, stationId, stationUuid, transactionId } = tx;
    const {
      sessionId,
      isFreeVend,
      driverUuid,
      isRoamingSession,
      guestStatus,
      guestHasHold,
      guestEmail,
      guestLanguage,
      tokenLookup,
      sessionTariff,
      linkedReservationId,
      autochargeVehicleId,
    } = started;
    // A payment gate failure, held until the rest of the Started step has run
    // and returned for projectStarted to rethrow after the buffer drain and
    // the station screen.
    let gateFailure: { err: unknown } | null = null;

    // The session has its tariff snapshot and reservation: the 2.1 handler
    // can answer the Started event with the running cost (OCTT TC_E_109).
    this.state.projectionQueue.signal(sessionPricedKey(stationId, transactionId));
    // The cycle reads only the stored session: ask for it now, not after the
    // gate and the notices, so a start gets its limit soon. The request at
    // the end of the projection queues the follow-up that sees the gate.
    await this.requestRecompute(stationId, 'session_started');

    const siteId = await this.deps.lookups.resolveSiteId(stationUuid);
    await this.deps.notify.notifyChange('session.started', stationUuid, siteId, sessionId);
    await this.markDepotPlanStale(siteId, 'session_started');
    const roamingIdToken = payload.idToken as string | null | undefined;
    if (isRoamingSession && roamingIdToken != null) {
      await this.deps.notify.linkCpoRoamingSession(
        sessionId,
        roamingIdToken,
        startedRemoteStartId(payload),
        tx.attempt.isLast,
      );
    }
    // Both repeat safely on a rerun: the link is ON CONFLICT DO NOTHING, and
    // the push sends the session's current state again.
    await this.deps.notify.notifyOcpiPush('session', { sessionId });

    // Notify guest session service for linking. Runs for both free-vend
    // and paid sessions: the guest portal polls /v1/portal/guest/status
    // and stays on "Starting charging" until guest_sessions.charging_session_id
    // is set. The Started projection links a paid guest eagerly; the worker
    // link this event triggers is the backstop (free vend, a failed link).
    const idTokenForGuest = payload.idToken as string | null;
    if (idTokenForGuest != null) {
      await this.publishGuestTransactionStarted(tx, sessionId, idTokenForGuest, 'started');
    }

    if (!isFreeVend) {
      // Driver notification: transaction started (awaited so it is recorded before the payment gate
      // can fire a PreAuthFailed notification, preserving chronological order in the portal drawer)
      // An Autocharge start sends session.AutochargeStarted in its place: the
      // same facts plus the vehicle and where to turn Autocharge off, so a
      // driver notices a start they did not make (email and push, no SMS).
      const driverIdForNotify = driverUuid;
      if (driverIdForNotify != null) {
        const startedSiteName = await this.deps.lookups.resolveSiteName(stationUuid);
        await tx.attempt.once('started:session-started-notification', async () => {
          const variables = {
            siteName: startedSiteName ?? '',
            stationId,
            transactionId,
            startedAt: startTime(tx),
          };
          if (autochargeVehicleId != null) {
            await dispatchDriverNotification(
              this.deps.sql,
              'session.AutochargeStarted',
              driverIdForNotify,
              {
                ...variables,
                ...(await autochargeNoticeVariables(this.deps.sql, autochargeVehicleId)),
              },
              ALL_TEMPLATES_DIRS,
              this.deps.pubsub,
              { sms: false },
            );
            return;
          }
          await dispatchDriverNotification(
            this.deps.sql,
            'session.Started',
            driverIdForNotify,
            variables,
            ALL_TEMPLATES_DIRS,
            this.deps.pubsub,
          );
        });
      }

      // Payment gate: pre-authorize or stop session if payment not possible.
      // Called here (not as a separate subscriber) to guarantee the session exists.
      // Awaited is safe because the EventBus already runs handlers fire-and-forget.
      // A failure stays fail-loud (rethrown at the end of the Started step,
      // logged by safeSubscribe), but the watch clear, the buffer drain and
      // the station screen below still run, so buffered events are not stuck.
      // A rerun keeps the first decision; a gate that failed runs again, and
      // its hold key (preauth_<sessionId>) makes the provider charge once.
      //
      // Cable plugged in first (E02, TxStartPoint EVConnected): a 2.1
      // transaction starts without an idToken, and the station sends the
      // idToken in the next event after authorization (E02.FR.01, E03.FR.01)
      // and offers energy only then. Such a session is not anonymous yet: the
      // gate waits for that event (linkFirstPresentedToken). One already
      // charging without authorization is stopped now (stopUnauthorizedSession),
      // and one that starts charging later is stopped then (Updated).
      const awaitingAuthorization =
        payload.idToken == null && driverUuid == null && !isRoamingSession && guestStatus == null;
      if (awaitingAuthorization) {
        if (getString(payload, 'chargingState') === 'Charging') {
          gateFailure = await this.stopUnauthorizedSession(tx, sessionId, 'started');
        } else {
          this.deps.logger.info(
            { sessionId, stationId, transactionId },
            'Transaction started without an idToken; payment gate waits for its authorization',
          );
        }
      } else {
        try {
          await tx.attempt.memo('started:gate', () =>
            runPaymentGate(this.deps, {
              sessionId,
              transactionId,
              driverId: driverUuid,
              stationDbId: stationUuid,
              ocppStationId: stationId,
              siteId: siteId ?? null,
              isRoaming: isRoamingSession,
              idToken: payload.idToken as string | undefined,
              guestStatus,
              guestHasHold,
              guestEmail,
              guestLanguage,
              fleetCardFleetId: tokenLookup?.fleetCardFleetId ?? null,
              tokenId: tokenLookup?.id ?? null,
              prepaidBalanceCents: tokenLookup?.prepaidCreditCents ?? null,
              reserved: linkedReservationId != null,
              sessionTariff,
            }),
          );
        } catch (err: unknown) {
          gateFailure = { err };
        }
      }
    }

    // The gate ran (or does not apply): an account session has its reserved
    // cost ceiling, which the 2.1 handler sends as transactionLimit.maxCost
    // (plan S8). A failed gate signals too: the handler then finds no ceiling.
    this.state.projectionQueue.signal(sessionGatedKey(stationId, transactionId));

    // A driver who starts charging at a station they were watching no
    // longer needs the "now free" alert (they can start on a startable but
    // not-yet-available connector, which never fires the watch). Clears only
    // the starting driver's own watch; other drivers watching this station
    // keep theirs. The null-driver subquery matches no rows, so guest/
    // anonymous starts are a no-op. Kept last in the Started block so it
    // never reorders the writes above. Fail-open.
    await this.clearStationWatch(stationUuid, sessionId);
    return gateFailure;
  }

  /**
   * Clears the session driver's watch of this station and of the unit (charger
   * box) the session's EVSE belongs to; watches of the station's other units
   * stay (see the Started step). Fail-open.
   */
  private async clearStationWatch(stationUuid: string, sessionId: string): Promise<void> {
    try {
      await this.deps.sql`
        DELETE FROM station_watches
        WHERE station_id = ${stationUuid}
          AND driver_id = (SELECT driver_id FROM charging_sessions WHERE id = ${sessionId})
          AND (unit_id IS NULL OR unit_id = (
            SELECT e.unit_id FROM charging_sessions s JOIN evses e ON e.id = s.evse_id
            WHERE s.id = ${sessionId}
          ))
      `;
    } catch (err) {
      this.deps.logger.warn({ err, stationUuid }, 'Station-watch clear-on-start failed');
    }
  }

  /**
   * The time a station stands at a cost limit of the CSMS is no charging time on the bill
   * (`limit_pauses`, session-pricing.ts). It starts with a CostLimitReached report whose answer
   * raised nothing, only when the station had got a ceiling and the cost had reached it: a limit
   * the driver sets frees no time. It ends when a higher ceiling is sent (takeChangedCeiling),
   * with the first event of another charging state, or with the session. Both statements are
   * guarded, so a rerun changes nothing.
   */
  private async recordLimitPause(
    sessionId: string,
    event: { atLimit: boolean; costCents: number | null; suspended: boolean; at: string },
  ): Promise<void> {
    if (event.atLimit) {
      await this.deps.sql`
        UPDATE charging_sessions
        SET limit_pauses = limit_pauses || jsonb_build_array(
              jsonb_build_object('from', ${event.at}::timestamptz, 'to', NULL)), updated_at = now()
        WHERE id = ${sessionId} AND status = 'active'
          AND cost_ceiling_sent_cents - ${CEILING_TOLERANCE_CENTS}::int
              <= GREATEST(COALESCE(${event.costCents}::int, cost_ceiling_sent_cents), current_cost_cents)
          AND billing_mode IS NOT NULL
          AND (jsonb_array_length(limit_pauses) = 0 OR limit_pauses->-1->>'to' IS NOT NULL)
      `;
    } else if (!event.suspended) {
      await this.deps.sql`
        UPDATE charging_sessions
        SET limit_pauses = jsonb_set(limit_pauses, '{-1,to}', to_jsonb(${event.at}::timestamptz)),
            updated_at = now()
        WHERE id = ${sessionId} AND status = 'active'
          AND jsonb_array_length(limit_pauses) > 0 AND limit_pauses->-1->>'to' IS NULL
      `;
    }
  }

  // A 2.1 station reported reaching the cost limit (triggerReason
  // CostLimitReached, E16.FR.05): noteCostLimitReached ends or keeps the
  // session, sends its station message and notice. A session under a limit
  // whose ceiling the handler raised at this report (payload
  // accountCeilingRaised, Updated only) goes on: the response sent the raised
  // limit and the station resumes. A once step: a rerun never claims again.
  // Inside it only a statement that never reached the server is retried; an
  // interrupted claim may have committed, so it warns.
  private async notePrepaidCostLimit(
    tx: TransactionEventContext,
    sessionId: string,
    stage: 'updated' | 'ended',
  ): Promise<void> {
    await tx.attempt.once(`${stage}:prepaid-cost-limit`, async () => {
      try {
        await noteCostLimitReached(
          this.deps,
          {
            sessionId,
            transactionId: tx.transactionId,
            ocppStationId: tx.stationId,
            stationDbId: tx.stationUuid,
          },
          {
            accountCeilingRaised: stage === 'updated' && tx.payload.accountCeilingRaised === true,
            transactionEnded: stage === 'ended',
            costCents: (tx.payload.costAtLimitCents as number | null | undefined) ?? null,
          },
        );
      } catch (err: unknown) {
        if (pgConnectionErrorKind(err) === 'not-sent') throw err;
        this.deps.logger.warn(
          { err, sessionId, transactionId: tx.transactionId },
          'Cost limit report not followed; continuing',
        );
      }
    });
  }

  /**
   * A session on a mixed EVSE started with no connector
   * named was priced from the Both tariffs. The first event that names the
   * connector stores it, and the session is re-priced from its start at that
   * connector's kind (repriceSessionForChargingKind, under the session row
   * lock). A station with local cost then gets the session's tariff (I11). The
   * same for a session whose EVSE was named after the start, also when its
   * station names no connector and the EVSE has one kind.
   */
  private async applyNamedConnector(
    sessionId: string,
    stationUuid: string,
    connectorId: number | null,
  ): Promise<void> {
    const [row] = await this.deps.sql`
      UPDATE charging_sessions cs
      SET connector_id = COALESCE(cs.connector_id, (
        SELECT c.id FROM connectors c
        WHERE c.evse_id = cs.evse_id AND c.connector_id = ${connectorId}
        LIMIT 1
      ))
      WHERE cs.id = ${sessionId} AND cs.status = 'active' AND cs.charging_kind IS NULL
        AND cs.evse_id IS NOT NULL
      RETURNING cs.evse_id, cs.connector_id, cs.energy_delivered_wh
    `;
    if (row == null) return;
    const kind = resolvableKind(
      await loadEvseChargingKind(
        this.deps.sql,
        row.evse_id as string,
        row.connector_id as string | null,
      ),
    );
    if (kind == null) return;
    const repriced = await repriceSessionForChargingKind(this.deps.sql, {
      sessionId,
      stationUuid,
      chargingKind: kind,
      basis: await getCompanyTaxBasis(),
      splitBilling: await isSplitBillingEnabled(),
    });
    if (!repriced) return;
    // The kind's tariff may be paid where the Both tariff was free: the next
    // meter reading runs the payment gate on the open segment (B3), a no-op
    // when it is free or the session already holds.
    await this.deps.sql`
      UPDATE charging_sessions SET payment_gate_due_at = now()
      WHERE id = ${sessionId} AND status = 'active' AND payment_gate_due_at IS NULL
    `;
    this.deps.logger.info(
      { sessionId, chargingKind: kind },
      'Priced the session at the kind of the connector its mixed EVSE named',
    );
    await sendSessionTariffChange(this.deps.sql, this.deps.pubsub, {
      sessionId,
      at: new Date(),
      energyWh: Number(row.energy_delivered_wh ?? 0),
    });
  }

  /**
   * A new charge under the transaction id of an ended session (`reusedTransaction`): true when
   * the event belongs to it. It gets no session, so its events change nothing. The station is
   * told to stop, again at most once in REUSED_ID_STOP_INTERVAL_MS while it reports, and its
   * security log names the charge once.
   */
  private async refuseReusedId(tx: TransactionEventContext): Promise<boolean> {
    const { stationId, stationUuid, transactionId, timestamp } = tx;
    const eventType = (tx.payload.eventType as string).toLowerCase() as
      | 'started'
      | 'updated'
      | 'ended';
    const starts = eventType === 'started';
    // Asked once: the first run of an end writes the row a retry would find.
    const reused = await tx.attempt.memo('reused-id', async () => {
      const event = { stationUuid, transactionId, at: timestamp, seqNo: tx.seqNo, starts };
      const found = await reusedTransaction(this.deps.sql, event);
      return found != null && !(await this.isResentEvent(tx, eventType)) ? found : null;
    });
    if (reused == null) return false;
    const key = transactionKey(stationId, transactionId);
    if (!reused.noted) {
      this.deps.logger.warn(
        { stationId, transactionId, seqNo: tx.seqNo, timestamp },
        'Transaction id of an ended session reused; the charge gets no session',
      );
      await tx.attempt.once(
        'reused-id:note',
        () => this.deps.sql`
          INSERT INTO security_events (station_id, type, severity, timestamp, tech_info)
          VALUES (${stationUuid}, ${REUSED_TRANSACTION_ID_EVENT}, 'warning', ${timestamp},
            ${reused.note})
        `,
      );
    }
    // Over: nothing to stop. Its security log event is written, whichever event came first.
    if (eventType === 'ended') {
      this.state.reusedIdStops.delete(key);
      return true;
    }
    const now = Date.now();
    const lastStop = reused.noted ? (this.state.reusedIdStops.get(key) ?? 0) : 0;
    if (now - lastStop >= REUSED_ID_STOP_INTERVAL_MS) {
      this.state.reusedIdStops.set(key, now);
      try {
        await publishOcppCommand(this.deps.pubsub, {
          stationId,
          action: 'RequestStopTransaction',
          payload: { transactionId },
          noQueue: true,
        });
      } catch (err) {
        this.deps.logger.warn(
          { err, stationId, transactionId },
          'Stop of a reused transaction id not sent; the next report asks again',
        );
      }
    }
    if (starts) {
      this.state.projectionQueue.signal(sessionPricedKey(stationId, transactionId));
      this.state.projectionQueue.signal(sessionGatedKey(stationId, transactionId));
    }
    return true;
  }

  /** When the event of an active session happened (`measureSession`), as an ISO time. */
  private async eventTime(
    tx: TransactionEventContext,
    sessionId: string,
    stage: 'updated',
  ): Promise<string> {
    const measured = await tx.attempt.memo(`${stage}:time`, () =>
      measureSession(this.deps.sql, {
        sessionId,
        stationAt: new Date(tx.timestamp),
        arrival: tx.arrival,
        samples: [],
      }),
    );
    return judgedText(measured?.at, tx.timestamp);
  }

  private async projectUpdated(tx: TransactionEventContext): Promise<void> {
    const {
      event,
      payload,
      stationId,
      stationUuid,
      transactionId,
      seqNo,
      triggerReason,
      timestamp,
      payloadJson,
    } = tx;
    const updatedRows = await this.deps.sql`
        SELECT id, evse_id, status FROM charging_sessions
        WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
      `;
    const updatedRow = updatedRows[0];
    const sessionId = updatedRow != null ? (updatedRow.id as string) : null;
    let sessionEvseUuid = updatedRow != null ? (updatedRow.evse_id as string | null) : null;
    // A queued Updated delivered after the Ended changes neither the idle
    // state nor the connector of the ended session (P5).
    const sessionActive = updatedRow != null && updatedRow.status === 'active';
    if (sessionId != null && (await this.isResentEvent(tx, 'updated'))) return;
    if (sessionId != null) {
      // What the start did not know yet, each through the function the start
      // uses: the EVSE and connector, the idToken with its driver and gate
      // (cable plugged in first, E02.FR.01, E03.FR.01), and the reservation.
      // All before this event's transaction_events row. A gate failure is
      // rethrown after the station screen.
      let gateFailure: { err: unknown } | null = null;
      if (sessionActive) {
        const placed = await this.takeNamedPlace(tx, sessionId, 'updated');
        if (placed) sessionEvseUuid = await this.resolveNamedEvse(tx);
        gateFailure = await this.takeLateStarter(tx, sessionId, 'updated', placed);
      }

      await tx.attempt.once('updated:transaction-event', async () => {
        try {
          await this.deps.sql`
            INSERT INTO transaction_events (session_id, event_type, seq_no, timestamp, trigger_reason, payload, number_of_phases_used)
            VALUES (${sessionId}, 'updated', ${seqNo}, ${timestamp}, ${triggerReason}, ${payloadJson}, ${tx.numberOfPhasesUsed})
            ON CONFLICT DO NOTHING
          `;
        } catch (txEvtErr: unknown) {
          // Only a statement that never reached the server is retried; an
          // interrupted one may have committed and goes on (see Started).
          if (pgConnectionErrorKind(txEvtErr) === 'not-sent') throw txEvtErr;
          this.deps.logger.warn(
            { err: txEvtErr, sessionId, transactionId },
            'Failed to insert transaction_event (session may have been deleted)',
          );
        }
      });

      if (triggerReason === 'CostLimitReached') {
        await this.notePrepaidCostLimit(tx, sessionId, 'updated');
      }

      // A session that started without an idToken and charges although no
      // event authorized it is stopped as anonymous, once.
      let unauthorizedFailure: { err: unknown } | null = null;
      if (
        sessionActive &&
        payload.idToken == null &&
        getString(payload, 'chargingState') === 'Charging'
      ) {
        unauthorizedFailure = await this.stopUnauthorizedSession(tx, sessionId, 'updated');
      }

      // Idle detection from chargingState (OCPP 2.1). Idle fees accrue only
      // while the EV suspends (SuspendedEV). Any other state (Charging, a
      // station-side SuspendedEVSE, EVConnected, Idle) closes an open period
      // at the event timestamp. Both UPDATEs touch only an active session.
      // First, an idle period open for IDLE_NOTICE_MIN_SECONDS at this event
      // notifies the driver or guest, before this event can end it (JB-2).
      const at = sessionActive ? await this.eventTime(tx, sessionId, 'updated') : timestamp;
      if (sessionActive) {
        await this.deps.notify.dispatchDueIdlingNotification(
          sessionId,
          stationId,
          transactionId,
          at,
        );
      }
      // 2.1 preconditioning status of the EV battery, kept for bus depot
      // systems (VDV 463 vehicle status). Only the four OCPP values.
      const preconditioningStatus = getString(payload, 'preconditioningStatus');
      if (
        sessionActive &&
        preconditioningStatus != null &&
        PRECONDITIONING_STATUSES.has(preconditioningStatus)
      ) {
        await this.deps.sql`
            UPDATE charging_sessions
            SET preconditioning_status = ${preconditioningStatus}, updated_at = now()
            WHERE id = ${sessionId} AND status = 'active'
              AND preconditioning_status IS DISTINCT FROM ${preconditioningStatus}
          `;
      }
      const chargingState = getString(payload, 'chargingState');
      if (chargingState != null) {
        if (chargingState === 'SuspendedEV') {
          await this.deps.sql`
              UPDATE charging_sessions
              SET idle_started_at = ${at}, updated_at = now()
              WHERE id = ${sessionId} AND status = 'active' AND idle_started_at IS NULL
            `;
        } else {
          await this.deps.sql`
              UPDATE charging_sessions
              SET idle_minutes = idle_minutes + GREATEST(0, EXTRACT(EPOCH FROM (${at}::timestamptz - idle_started_at)) / 60),
                  idle_started_at = NULL,
                  updated_at = now()
              WHERE id = ${sessionId} AND status = 'active' AND idle_started_at IS NOT NULL
                AND idle_started_at <= ${at}::timestamptz
            `;
        }
      }

      if (chargingState != null) {
        await this.recordLimitPause(sessionId, {
          costCents: (payload.costAtLimitCents as number | null | undefined) ?? null,
          atLimit:
            triggerReason === 'CostLimitReached' &&
            chargingState === 'SuspendedEVSE' &&
            payload.accountCeilingRaised !== true,
          suspended: chargingState === 'SuspendedEVSE',
          at,
        });
      }

      // Update connector status from chargingState (OCPP 2.1 enrichment).
      // Portal SSE forwarder only relays 'station.status', so the
      // 'session.updated' notify below isn't enough -- we publish here too.
      if (chargingState != null && sessionActive && !isOfflineEvent(payload)) {
        const connectorStatus = CHARGING_STATE_TO_STATUS[chargingState];
        if (connectorStatus != null && sessionEvseUuid != null) {
          await applyEvseChargingState(this.deps.sql, sessionEvseUuid, connectorStatus, timestamp);
          const updatedStationStatusSiteId = await this.deps.lookups.resolveSiteId(stationUuid);
          await this.deps.notify.notifyChange(
            'station.status',
            stationUuid,
            updatedStationStatusSiteId,
          );
        }
      }

      // The station still runs a transaction the CSMS asked it to stop.
      await tx.attempt.memo('updated:repeat-stop', () =>
        repeatSessionStop(this.deps, stationId, sessionId),
      );

      const siteId = await this.deps.lookups.resolveSiteId(stationUuid);
      await this.deps.notify.notifyChange('session.updated', stationUuid, siteId, sessionId);
      await this.deps.notify.notifyOcpiPush('session', { sessionId });

      // Driver notification: transaction updated (throttled to once per 15 min via DB,
      // the first one 15 min after the start: the start has its own notice).
      // Gate on status = 'active' so a stray TransactionEvent.Updated that
      // arrives after the payment gate stopped the session (faulted/failed)
      // does not fire a phantom "session update" notification.
      // The claim keeps its first result on a rerun, so a rerun after a later
      // failure still sends the notice it claimed. An interrupted claim that
      // committed reads as already claimed on the rerun, and that notice is
      // skipped (it is throttled, the next one follows).
      const throttleResult = await tx.attempt.memo(
        'updated:notify-claim',
        () => this.deps.sql`
          UPDATE charging_sessions
          SET last_update_notified_at = now()
          WHERE id = ${sessionId}
            AND driver_id IS NOT NULL
            AND status = 'active'
            AND COALESCE(last_update_notified_at, started_at)
              < now() - make_interval(secs => ${SESSION_UPDATE_THROTTLE_MS / 1000})
          RETURNING driver_id, energy_delivered_wh, current_cost_cents, started_at,
                    tax_cents, UPPER(currency) AS currency
        `,
      );
      const updatedSession = throttleResult[0];
      if (updatedSession != null) {
        const startedAtDate = new Date(updatedSession.started_at as string);
        const durationMinutes = Math.round((Date.now() - startedAtDate.getTime()) / 60000);
        const updatedSiteName = await this.deps.lookups.resolveSiteName(stationUuid);
        // Fire-and-forget as before; once records that it was sent.
        await tx.attempt.once('updated:session-updated-notification', () => {
          void this.deps.eventBus.track(
            dispatchDriverNotification(
              this.deps.sql,
              'session.Updated',
              updatedSession.driver_id as string,
              {
                siteName: updatedSiteName ?? '',
                stationId,
                transactionId,
                energyDeliveredWh: updatedSession.energy_delivered_wh as number,
                currentCostCents: updatedSession.current_cost_cents as number,
                costFormatted: notificationMoney(
                  (updatedSession.current_cost_cents as number | null) ?? 0,
                  updatedSession.currency as string,
                ),
                // Templates label the cost "incl. tax" only when it contains
                // tax: the tax stored with the running cost, not a tariff rate.
                costIncludesTax: costContainsTax(
                  updatedSession.current_cost_cents as number | null,
                  updatedSession.tax_cents as number | null,
                ),
                currency: updatedSession.currency as string,
                durationMinutes,
              },
              ALL_TEMPLATES_DIRS,
              this.deps.pubsub,
            ),
          );
          return Promise.resolve();
        });
      }

      const updatedChargingState = getString(payload, 'chargingState');
      await this.publishTransactionScreen(tx, sessionId, 'updated', updatedChargingState);
      if (gateFailure != null) throw gateFailure.err;
      if (unauthorizedFailure != null) throw unauthorizedFailure.err;
    } else {
      this.state.txBuffer.add(stationId, transactionId, event);
    }
  }

  /**
   * The meter values of an Ended are part of it: stored, and their idle time and
   * tariff changes taken, before the session is measured and priced.
   */
  private async projectEndReadings(tx: TransactionEventContext): Promise<{ err: unknown } | null> {
    const { event, payload, timestamp, attempt } = tx;
    if (!Array.isArray(payload.meterValues)) return null;
    try {
      await this.projectReadings(
        {
          ...event,
          payload: { ...payload, messageAt: timestamp, source: 'TransactionEvent', ending: true },
        },
        attempt,
      );
      return null;
    } catch (err: unknown) {
      if (pgConnectionErrorKind(err) != null && !attempt.isLast) throw err;
      this.deps.logger.error(
        { err, stationId: tx.stationId, transactionId: tx.transactionId },
        'The readings sent with the end failed; ending the session without their idle time and tariff changes',
      );
      return { err };
    }
  }

  /** The credit and usage limit notices of a session, after its final cost. Fail-open. */
  private async noteFinalUse(sessionId: string): Promise<void> {
    try {
      const [row] = await this.deps.sql`
      SELECT cs.billing_fleet_id, cs.driver_id, cs.token_id, dt.fleet_id AS card_fleet_id,
             cs.billing_mode = 'account' AS account
      FROM charging_sessions cs
      LEFT JOIN driver_tokens dt ON dt.id = cs.token_id
      WHERE cs.id = ${sessionId}
    `;
      if (row == null) return;
      const fleetId = row.account === true ? (row.billing_fleet_id as string | null) : null;
      const cardFleetId = row.card_fleet_id as string | null;
      if (fleetId != null)
        trackRunningFleetCreditNotices(this.deps, fleetId, this.state.fleetCredit);
      trackRunningUsageLimitNotices(
        this.deps,
        {
          tokenId: cardFleetId != null ? (row.token_id as string | null) : null,
          fleetId,
          driverId: fleetId != null ? (row.driver_id as string | null) : null,
          cardFleetId,
        },
        this.state.fleetCredit,
      );
    } catch (err: unknown) {
      this.deps.logger.warn({ err, sessionId }, 'Limit notices of an ended session failed');
    }
  }

  private async projectEnded(tx: TransactionEventContext): Promise<void> {
    const {
      event,
      payload,
      stationId,
      stationUuid,
      transactionId,
      seqNo,
      triggerReason,
      timestamp,
      payloadJson,
    } = tx;
    const stoppedReason = getString(payload, 'stoppedReason');

    if (await this.isResentEvent(tx, 'ended')) return;
    if (await this.recordLateEnded(tx)) {
      const failure = await this.projectEndReadings(tx);
      if (failure != null) throw failure.err;
      return;
    }
    // The readings and status reports the station sent before run on the station's
    // own lane: every one of them counts in this end, however slow the database is.
    if (projectionLane(event) !== stationId) {
      await this.state.projectionQueue.enqueue(stationId, () => Promise.resolve());
    }

    // The EVSE, an idToken (or a portal remote start's remoteStartId) or a
    // reservation first named in the Ended event (E03.FR.01: the event after
    // authorization can be the last one): taken while the session is still
    // active, so the settlement debits a prepaid token or captures the card
    // hold. A gate failure is rethrown at the end.
    let gateFailure: { err: unknown } | null = null;
    if (
      payload.idToken != null ||
      payload.remoteStartId != null ||
      payload.reservationId != null ||
      eventEvseId(payload) > 0
    ) {
      const [activeSession] = await this.deps.sql`
        SELECT id FROM charging_sessions
        WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
          AND status = 'active'
      `;
      if (activeSession != null) {
        const activeId = activeSession.id as string;
        const placed = await this.takeNamedPlace(tx, activeId, 'ended');
        gateFailure = await this.takeLateStarter(tx, activeId, 'ended', placed);
      }
    }

    const readingsFailure = await this.projectEndReadings(tx);
    gateFailure ??= readingsFailure;

    // Check if this session was stopped due to a payment failure (pre-auth or missing payment method)
    const failedPaymentRows = await this.deps.sql`
        SELECT id FROM payment_records
        WHERE session_id = (
          SELECT id FROM charging_sessions
          WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
        )
          AND status = 'failed'
        LIMIT 1
      `;
    const hasPaymentFailure = failedPaymentRows.length > 0;

    // A station that ends the transaction at its cost limit: tell a prepaid
    // driver before the Ended UPDATE, while the session is still active.
    if (triggerReason === 'CostLimitReached') {
      const [limitSession] = await this.deps.sql`
        SELECT id FROM charging_sessions
        WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
      `;
      if (limitSession != null) {
        await this.notePrepaidCostLimit(tx, limitSession.id as string, 'ended');
      }
    }

    // When the session ended and what it measured, from the station's times and
    // registers and the readings before (session-measurement.ts). Every later
    // step reads the stored row. Memoized: the end is judged once.
    const [endingSession] = await this.deps.sql`
        SELECT id, status = 'active' AND idle_started_at IS NOT NULL AS idling
        FROM charging_sessions
        WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
      `;
    const measured =
      endingSession != null
        ? await tx.attempt.memo('ended:measured', () =>
            measureSessionEnd(this.deps.sql, {
              sessionId: endingSession.id as string,
              stationAt: new Date(timestamp),
              arrival: tx.arrival,
              samples: endSamples(payload, timestamp),
              byCsms: event.eventType === SESSION_ENDED_BY_CSMS,
              readingsFailed: readingsFailure != null,
            }),
          )
        : null;
    const endedAt = judgedText(measured?.at, timestamp);
    // An idle period open for IDLE_NOTICE_MIN_SECONDS at the end notifies
    // the driver before the Ended UPDATE folds it; a shorter one (an EV that
    // reports full and ends the transaction a moment later) sends nothing
    // (JB-2). A rerun after the UPDATE finds no active session.
    if (endingSession?.idling === true) {
      await this.deps.notify.dispatchDueIdlingNotification(
        endingSession.id as string,
        stationId,
        transactionId,
        endedAt,
      );
    }

    const endStatus = hasPaymentFailure ? 'faulted' : 'completed';
    const meterStopVal = meterRegister(payload.meterStop);
    // Preserve a terminal status (faulted/failed) that the payment-gate
    // eager-cleanup already set. The pre-fix UPDATE unconditionally flipped
    // the session back to 'completed' for the MissingPaymentMethod path
    // (no payment_records row -> hasPaymentFailure false), which then let
    // the cost-calc block below apply pricePerSession against an
    // already-stopped session.
    await this.deps.sql`
        UPDATE charging_sessions
        SET status = CASE
              WHEN status IN ('faulted', 'failed') THEN status
              ELSE ${endStatus}
            END,
            ended_at = ${endedAt},
            -- An idle period still open at the end closes at the end (JC-2).
            idle_minutes = idle_minutes + COALESCE(
              GREATEST(0, EXTRACT(EPOCH FROM (${endedAt}::timestamptz - idle_started_at)) / 60), 0),
            idle_started_at = NULL,
            stopped_reason = COALESCE(stopped_reason, ${stoppedReason}),
            meter_stop = COALESCE(${meterStopVal}, meter_stop),
            updated_at = now()
        WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
      `;

    const sessionRows = await this.deps.sql`
        SELECT id, evse_id, status, tariff_id, current_cost_cents, started_at, ended_at,
               energy_delivered_wh, currency, tariff_tax_rate, idle_started_at, idle_minutes,
               reservation_id, free_vend, site_id, billing_mode,
               ((billing_mode = 'account' AND billing_fleet_id IS NOT NULL)
                 OR energy_limit_wh IS NOT NULL) AS has_limits
        FROM charging_sessions
        WHERE station_id = ${stationUuid} AND transaction_id = ${transactionId}
      `;
    const sessionRow = sessionRows[0];
    if (sessionRow != null) {
      const sessionId = sessionRow.id as string;
      const endedEvseUuid = sessionRow.evse_id as string | null;

      // The ISO 15118 charging needs belong to the EV of this transaction.
      // Left in place, its departure time would steer the next session on the
      // EVSE (load management priority) and show as current needs.
      if (endedEvseUuid != null) {
        await this.deps.sql`
          DELETE FROM ev_charging_needs n
          USING evses e
          WHERE e.id = ${endedEvseUuid} AND n.station_id = e.station_id AND n.evse_id = e.evse_id
        `;
      }

      // OCPP 2.1: chargingState is on transactionInfo of the Ended event (e.g. EVConnected
      // when the cable is still plugged after a remote stop). Mirror the Updated-handler
      // behaviour so the connector badge transitions out of 'charging' even when the
      // station does not send a follow-up StatusNotification.
      const endedChargingState = getString(payload, 'chargingState');
      if (endedChargingState != null && !isOfflineEvent(payload)) {
        const endedConnectorStatus = CHARGING_STATE_TO_STATUS[endedChargingState];
        if (endedConnectorStatus != null && endedEvseUuid != null) {
          await applyEvseChargingState(
            this.deps.sql,
            endedEvseUuid,
            endedConnectorStatus,
            timestamp,
          );
          const endedSiteId = await this.deps.lookups.resolveSiteId(stationUuid);
          await this.deps.notify.notifyChange('station.status', stationUuid, endedSiteId);
        }
      }

      // The EV never connected (EVConnectTimeout, no energy): the session
      // fails and is not billed (C20.FR.02/03). A faulted or failed status
      // the CASE guard preserved stays (P5). The cost is zeroed eagerly so
      // the settlement below cancels the hold, and `sessionStatus` carries
      // the status this update wrote: `sessionRow` was read before it.
      const isTimeoutEnd = isUnbilledTimeoutEnd({
        triggerReason,
        stoppedReason,
        energyWh: Number(sessionRow.energy_delivered_wh ?? 0),
      });
      let sessionStatus = sessionRow.status as string;
      if (isTimeoutEnd) {
        await this.deps.sql`
            UPDATE charging_sessions
            SET status = CASE WHEN status IN ('faulted', 'failed') THEN status ELSE 'failed' END,
                final_cost_cents = 0,
                current_cost_cents = 0,
                updated_at = now()
            WHERE id = ${sessionId}
          `;
        if (sessionStatus !== 'faulted') sessionStatus = 'failed';
      }

      // If this session was linked to a reservation and it ended in a
      // non-success state, write a follow-up audit row so the reservation
      // timeline shows the real outcome instead of leaving the prior `used`
      // transition as the last word. Reservation status stays `in_use` --
      // the driver did attempt to consume the reservation -- but the audit
      // log records why the attempt didn't produce a real charging session.
      if (endStatus === 'faulted' || isTimeoutEnd) {
        const failureReason = hasPaymentFailure
          ? `faulted (payment failure)${stoppedReason != null ? `: ${stoppedReason}` : ''}`
          : `failed (timeout)${stoppedReason != null ? `: ${stoppedReason}` : ''}`;
        await tx.attempt.once('ended:reservation-fault', () =>
          this.deps.notify.auditLinkedReservationFault(sessionId, failureReason),
        );
      }

      await tx.attempt.once('ended:transaction-event', async () => {
        try {
          await this.deps.sql`
            INSERT INTO transaction_events (session_id, event_type, seq_no, timestamp, trigger_reason, payload, number_of_phases_used)
            VALUES (${sessionId}, 'ended', ${seqNo}, ${timestamp}, ${triggerReason}, ${payloadJson}, ${tx.numberOfPhasesUsed})
            ON CONFLICT DO NOTHING
          `;
        } catch (txEvtErr: unknown) {
          // Only a statement that never reached the server is retried; an
          // interrupted one may have committed and goes on (see Started).
          if (pgConnectionErrorKind(txEvtErr) === 'not-sent') throw txEvtErr;
          this.deps.logger.warn(
            { err: txEvtErr, sessionId, transactionId },
            'Failed to insert transaction_event (session may have been deleted)',
          );
        }
      });

      // Compute final cost from snapshotted tariff rates. Skip when the
      // session was already faulted/failed by the payment gate (or any
      // other pre-stop path), or failed by the timeout end above: the
      // driver is not charged, so pricePerSession + tax would be a phantom
      // cost in Recent Sessions and the portal, and a capture of the hold.
      const skipCostCalc = sessionStatus === 'faulted' || sessionStatus === 'failed';
      const hasTariffSnapshot = sessionRow.tariff_id != null;
      if (sessionRow.free_vend === true && !skipCostCalc) {
        // Free vend: the session is not billed, so its final cost is a zero
        // with a zero split (finding J4), not unknown. A free vend session
        // has no tariff snapshot, so the branch below would leave it null.
        await storeFinalCost(
          this.deps.sql,
          sessionId,
          chargedCostBreakdown(0, 0, await getCompanyTaxBasis()),
        );
      } else if (hasTariffSnapshot && !skipCostCalc) {
        const billedEnd = new Date(sessionRow.ended_at as string);
        const energyWh = Number(sessionRow.energy_delivered_wh ?? 0);
        const idleMinutes = sessionIdleMinutesAt(
          {
            idleStartedAt:
              sessionRow.idle_started_at != null
                ? new Date(sessionRow.idle_started_at as string)
                : null,
            idleMinutes: Number(sessionRow.idle_minutes ?? 0),
          },
          billedEnd,
        );

        // End the tariff segments at the reported end (finding B6): a
        // segment the boundary job opened at or after it is removed, and the
        // latest remaining one closes at the end with the idle not yet
        // attributed to the other segments.
        await closeSegmentsAt(this.deps.sql, sessionId, billedEnd, energyWh, idleMinutes);

        // The one cost assembly prices the session from its snapshots. The 2.x
        // handler answers with what is stored here (I03.FR.02).
        const breakdown = await priceSessionAt(this.deps.sql, sessionId, billedEnd, energyWh);
        if (breakdown != null && sessionRow.billing_mode == null) {
          await storeFinalCost(this.deps.sql, sessionId, breakdown);
        } else if (breakdown != null) {
          // At most what the money limits of its fleet or RFID card leave.
          await chargeUnderLimits(this.deps.sql, sessionId, breakdown, {
            measuredAt: billedEnd,
            final: true,
          });
        }
      }
      this.state.projectionQueue.signal(sessionBilledKey(stationId, transactionId));
      if (sessionRow.has_limits === true) await this.noteFinalUse(sessionId);

      // The site the session happened at (charging_sessions.site_id) prices
      // its electricity cost, sets its carbon region and scopes its end
      // notice, so a station moved to another site later does not move the
      // session's money. A session without one
      // (inserted by an older pod during a rolling upgrade) uses the
      // station's site, which is what the insert would have stamped.
      const sessionSiteId =
        (sessionRow.site_id as string | null) ??
        (await this.deps.lookups.resolveSiteId(stationUuid));

      // Carbon footprint calculation. LEFT JOIN so we can distinguish
      // "site has no carbon region set" (silent skip, common default
      // state) from "site references a carbon region with no matching
      // factor row" (data anomaly worth logging - typo'd region_code
      // or a factor row deleted out-of-band).
      try {
        const carbonRows = await this.deps.sql`
            SELECT s.carbon_region_code, cif.carbon_intensity_kg_per_kwh
            FROM sites s
            LEFT JOIN carbon_intensity_factors cif ON cif.region_code = s.carbon_region_code
            WHERE s.id = ${sessionSiteId}
          `;
        const carbonRow = carbonRows[0];
        const regionCode = carbonRow?.['carbon_region_code'] as string | null | undefined;
        const intensityRaw = carbonRow?.['carbon_intensity_kg_per_kwh'] as
          | string
          | number
          | null
          | undefined;
        if (regionCode != null && intensityRaw == null) {
          this.deps.logger.warn(
            { sessionId, stationUuid, regionCode },
            'Carbon intensity factor missing for region; CO2 calculation skipped',
          );
        } else if (intensityRaw != null) {
          const intensity = Number(intensityRaw);
          const sessionEnergyWh = Number(sessionRow.energy_delivered_wh ?? 0);
          if (sessionEnergyWh > 0 && Number.isFinite(intensity) && intensity > 0) {
            // calculateCo2AvoidedKg clamps to >= 0 so dirty grids never
            // produce a negative "avoided" value.
            const co2Avoided = calculateCo2AvoidedKg(sessionEnergyWh, intensity);
            // Idempotency guard: TransactionEvent Ended can fire more than
            // once for a session (station retry, projection retry); the
            // co2 value must not be overwritten if it was already
            // computed against the same intensity factor.
            await this.deps.sql`
                UPDATE charging_sessions SET co2_avoided_kg = ${co2Avoided}, updated_at = now()
                WHERE id = ${sessionId} AND co2_avoided_kg IS NULL
              `;
          }
        }
      } catch (carbonErr: unknown) {
        // A lost connection goes to the projection retry (the UPDATE is
        // guarded, so the rerun writes it once). On the last run it warns and
        // continues, as do the electricity cost and reservation used steps,
        // so the session ended SSE, the OCPI push, the TransactionEnded
        // publish (guest finalization) and the station screen still run.
        if (pgConnectionErrorKind(carbonErr) != null && !tx.attempt.isLast) throw carbonErr;
        this.deps.logger.warn({ err: carbonErr, sessionId }, 'Failed to compute CO2 avoided');
      }

      const siteId = sessionSiteId;

      // Electricity cost (operator's wholesale cost). Forward-only: computed
      // once at session end against the site's TOU rate periods, never
      // backfilled. Fail-open: a missing rate config or any error leaves the
      // column null and never blocks session completion. A null cost is
      // logged at info with its reason; profit leaves such a session out
      // (session-revenue.ts) unless it delivered no energy.
      const logNoElectricityCost = (reason: string): void => {
        this.deps.logger.info(
          { sessionId, stationId: tx.stationId, siteId, reason },
          'Electricity cost not recorded',
        );
      };
      if (siteId == null) {
        logNoElectricityCost('no_site');
      } else {
        try {
          const periods = await getElectricityRatePeriodsForSite(siteId);
          if (periods.length === 0) {
            logNoElectricityCost('no_periods');
          } else {
            const [ctxRow] = await this.deps.sql`
                SELECT cs.started_at, cs.ended_at, s.timezone
                FROM charging_sessions cs
                JOIN sites s ON s.id = ${siteId}
                WHERE cs.id = ${sessionId}
              `;
            const timezone = (ctxRow?.['timezone'] as string | null) ?? undefined;
            const endedAtValue = ctxRow?.['ended_at'] as string | Date | null | undefined;
            const ratedAt = endedAtValue != null ? new Date(endedAtValue) : new Date();
            const startedAtValue = ctxRow?.['started_at'] as string | Date | null | undefined;
            const cost = await sessionElectricityCost(
              this.deps.sql,
              {
                id: sessionId,
                startedAt: startedAtValue != null ? new Date(startedAtValue) : null,
                endedAt: ratedAt,
                energyWh: Number(sessionRow.energy_delivered_wh ?? 0),
                timezone,
              },
              periods,
            );
            if (cost.costCents == null) {
              logNoElectricityCost(cost.reason);
            } else {
              await this.deps.sql`
                  UPDATE charging_sessions
                  SET electricity_cost_cents = ${cost.costCents}, updated_at = now()
                  WHERE id = ${sessionId} AND electricity_cost_cents IS NULL
                `;
            }
          }
        } catch (electricityErr: unknown) {
          // A lost connection goes to the projection retry (guarded UPDATE).
          if (pgConnectionErrorKind(electricityErr) != null && !tx.attempt.isLast)
            throw electricityErr;
          this.deps.logger.warn(
            { err: electricityErr, sessionId },
            'electricity cost calculation failed',
          );
        }
      }

      await this.deps.notify.notifyChange('session.ended', stationUuid, siteId, sessionId);
      await this.deps.notify.notifyOcpiPush('session', { sessionId });
      await this.markDepotPlanStale(siteId, 'session_ended');

      // The session of an in_use hold ended: in_use -> used, audited (G17).
      const reservationUuidForEnd = sessionRow.reservation_id as string | null;
      if (reservationUuidForEnd != null) {
        await markReservationUsed(this.deps, {
          reservationDbId: reservationUuidForEnd,
          sessionId,
          stationUuid,
          siteId,
        }).catch((err: unknown) => {
          // A lost connection goes to the projection retry (guarded UPDATE).
          if (pgConnectionErrorKind(err) != null && !tx.attempt.isLast) throw err;
          this.deps.logger.error({ err }, 'failed to transition reservation to used');
        });
      }

      // Notify guest session service for payment finalization
      await tx.attempt.once('ended:csms-transaction-ended', async () => {
        try {
          const endPayload = JSON.stringify({
            type: 'TransactionEnded',
            sessionId,
            stationId,
            transactionId,
          });
          await this.deps.pubsub.publish('csms_events', endPayload);
        } catch (err) {
          this.deps.logger.debug(
            { err, sessionId },
            'Transaction-ended SSE publish failed; continuing',
          );
        }
      });

      // The driver's session.Completed and session.Receipt are sent after the
      // payment settlement (notifySessionEnded, from settleTransactionEnded), so
      // they can say when nothing was charged.

      // The station does not know a session the CSMS ended (superseded or
      // ghost), and may be in a new transaction: its screen is left alone.
      if (event.eventType !== SESSION_ENDED_BY_CSMS) {
        await this.publishTransactionScreen(tx, sessionRow.id as string, 'ended', null);
      }

      // Free the per-session CostUpdated throttle entry now that the
      // session is over. Without this the Map grows unbounded over the
      // process lifetime.
      this.state.costUpdated.forget(sessionRow.id as string);
      this.state.energyLimit.forget(sessionRow.id as string);
    } else {
      this.state.txBuffer.add(stationId, transactionId, event);
    }
    if (gateFailure != null) throw gateFailure.err;
  }

  async endByCsms(event: DomainEvent, attempt: ProjectionAttempt): Promise<void> {
    const stationId = event.payload.stationId as string;
    const transactionId = event.payload.transactionId as string;
    // Transaction ids are unique per station only (N4). Memoized: a projection
    // retry after the end committed keeps the first answer and still settles.
    const status = await attempt.memo('csms-end:status', async () => {
      const [row] = await this.deps.sql`
        SELECT cs.status FROM charging_sessions cs
        JOIN charging_stations st ON st.id = cs.station_id
        WHERE st.station_id = ${stationId} AND cs.transaction_id = ${transactionId}
      `;
      return (row?.status as string | undefined) ?? null;
    });
    if (status !== 'active') return;
    await this.project(event, attempt);
    await settleTransactionEnded(this.deps, event, attempt);
  }
}
