// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, and } from 'drizzle-orm';
import {
  db,
  siteLoadManagement,
  client,
  recentCreditProfileIds,
  recordHeldStations,
  writeLoadManagementRecords,
} from '@evtivity/database';
import type { LoadAllocationHeader } from '@evtivity/database';
import {
  baseMightKw,
  heldForLimitCheck,
  mayBeCharging,
  CREDIT_CLOCK_MARGIN_MS,
  creditBoundUnknown,
  creditClearDue,
  creditClearProfileIds,
  creditMightKw,
  creditSentIdKnown,
  CREDIT_PROFILE_MAX_HOLD_MS,
  creditMayHold,
  stationLimitRecord,
  parseAppliedAllocations,
  hasUnconfirmedLimit,
  creditRetryInBackoff,
  evseDefaultInBackoff,
  evseLimitInBackoff,
  retiredLimitClearDue,
  txProfileClearsDue,
  carriedTxProfiles,
  carriedSessionStops,
  withExpiredConfirmationWaits,
  stationCredit,
  type AppliedAllocation,
  type AppliedCredit,
} from './load-limit-entries.js';
import type { LoadAllocationStrategy, ServiceLogger } from '@evtivity/lib';
import {
  appliedEvseLimit,
  evseDefaultCommands,
  evseDefaultReleases,
  retiredDefaultReleases,
  evseLimitCommands,
  evseLimitReleases,
} from './evse-limit-profiles.js';
import type {
  AppliedEvseDefault,
  AppliedEvseLimit,
  EvseDefaultCommand,
  EvseLimitCommand,
} from './evse-limit-profiles.js';
import { allocationSendEntries } from './load-allocation-entries.js';
import { swappableRejectedUnits } from './load-management-rate-units.js';
import { alertHeldStations, recordAndAlertUnboundBreach } from './load-management-held-alert.js';
import type { UnboundBreachNode } from './load-management-unbound-breach.js';
import {
  type SiteAllocation,
  computeSiteAllocation,
  stationsWithoutCredit,
  withoutUnholdableCredits,
} from './load-management-site-allocation.js';
import type { StationPowerInfo } from './load-management-model.js';
import { planOwnedSessions, clearHeldPlanProfiles } from './load-management-plan-bridge.js';
import {
  clearLoadManagementProfiles,
  LOAD_MANAGEMENT_CUT_CONFIRM_MS,
  type CreditLimit,
  allocationKey,
  prepareAllocationSend,
  stationRates,
  runLimitSend,
} from './load-management-send.js';
import { LOAD_MANAGEMENT_REFRESH_MS, takesCreditProfile } from './load-management-profiles.js';
import { summarizeSiteCapacity } from './load-management-allocation.js';
import {
  refreshCreditProfiles,
  mightMap,
  countedLimits,
} from './load-management-credit-refresh.js';
import { stopSessionsForFloors } from './load-management-session-stops.js';
import { countedLimitKw, type SessionStopChoice } from './load-management-unproven-pauses.js';

/** A site row of the cycle: its id, strategy and stored records. */
export interface LoadManagementSiteRow {
  siteId: string;
  strategy: LoadAllocationStrategy;
  appliedAllocations: unknown;
  appliedAt: Date | null;
}

/**
 * What the cycle of one site reads and does outside its records: the
 * allocation over the site tree, the depot plan's sessions, the profile
 * clears, the plan profiles, whether load management is still on, and the
 * time. `siteCycleSources` gives the ones of a running worker.
 */
export interface SiteCycleSources {
  allocate: (
    previous: readonly AppliedAllocation[] | null,
  ) => Promise<SiteAllocation & { status: { totalDrawKw: number; stations: StationPowerInfo[] } }>;
  planOwnedSessions: (due: boolean) => Promise<Set<string> | null>;
  clearProfiles: (stationIds: string[]) => Promise<boolean>;
  /** Clears the depot plan TxProfiles the site's stations may still hold. */
  planProfiles: (
    allocation: SiteAllocation & { status: { totalDrawKw: number; stations: StationPowerInfo[] } },
  ) => Promise<void>;
  isEnabled: () => Promise<boolean>;
  now: () => Date;
  /**
   * The credit profile ids the allocation log recorded per station since a
   * time; a rejection keeps those credits unknown this cycle. Absent: no log
   * to read, the ids of the record and the reports only.
   */
  creditProfileIds?: (stationDbIds: string[], since: Date) => Promise<Map<string, number[]>>;
  /** Records the charging stations held until their sessions end (I10), for the alert. */
  recordHeld?: (knownIds: string[], heldIds: string[], now: Date) => Promise<void>;
  /** Records the unavoidable breach (I1) and alerts the operators of the stations that joined it. */
  recordBreach?: (nodes: UnboundBreachNode[], now: Date) => Promise<void>;
  /** Ends the sessions D6 chose (`SiteAllocation.sessionStops`). */
  stopSessions?: (choices: SessionStopChoice[]) => Promise<void>;
}

export function siteCycleSources(
  site: LoadManagementSiteRow,
  log: ServiceLogger,
  allowSimulatedEnergyAssets: boolean,
  clockOffsetMs = 0,
  templatesDirs?: string[],
): SiteCycleSources {
  // The cycle runs on the database clock, which also stamps the reply backoffs,
  // so a worker clock off the OCPP server's never shifts a backoff.
  const nowMs = (): number => Date.now() + clockOffsetMs;
  return {
    allocate: (previous) =>
      computeSiteAllocation(site.siteId, site.strategy, previous, {
        replan: true,
        log,
        allowSimulatedEnergyAssets,
        nowMs: nowMs(),
      }),
    planOwnedSessions: (due) => planOwnedSessions(site.siteId, due, log),
    clearProfiles: (stationIds) => clearLoadManagementProfiles(stationIds, log),
    planProfiles: (allocation) =>
      clearHeldPlanProfiles(site.siteId, allocation.status.stations, log),
    isEnabled: async () => {
      const [state] = await db
        .select({ isEnabled: siteLoadManagement.isEnabled })
        .from(siteLoadManagement)
        .where(eq(siteLoadManagement.siteId, site.siteId));
      return state?.isEnabled === true;
    },
    now: () => new Date(nowMs()),
    creditProfileIds: (stationDbIds, since) => recentCreditProfileIds(stationDbIds, since),
    recordHeld: (knownIds, heldIds, now) => recordHeldStations(client, knownIds, heldIds, now),
    recordBreach: (nodes, now) =>
      recordAndAlertUnboundBreach(site.siteId, nodes, log, templatesDirs, now),
    stopSessions: async (choices) => {
      await stopSessionsForFloors(choices, log);
    },
  };
}

/** How far the database clock is ahead of this process, ms (0 when it cannot be read). */
async function databaseClockOffsetMs(log: ServiceLogger): Promise<number> {
  try {
    const before = Date.now();
    const [row] = await client<{ ms: number | string }[]>`
      SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`;
    const after = Date.now();
    return row == null ? 0 : Number(row.ms) - (before + after) / 2;
  } catch (err: unknown) {
    log.warn({ err }, 'Reading the database clock failed, the cycle uses the worker clock');
    return 0;
  }
}

/**
 * One load management cycle of one site: the allocation, the records each
 * station keeps, the send (or the credit refresh on a cycle that changes
 * nothing), the clears of the stations no longer managed. Throws on a
 * failure the caller counts as a failed site. Returns the allocation log
 * writes that failed.
 */
export async function runSiteLoadManagement(
  site: LoadManagementSiteRow,
  log: ServiceLogger,
  sources: SiteCycleSources,
): Promise<{ logFailures: number }> {
  let logFailures = 0;
  const now = sources.now();
  const nowMs = now.getTime();
  const sinceSendMs = site.appliedAt == null ? null : nowMs - site.appliedAt.getTime();
  // A record still awaiting a reply after the last send's confirmation wait is
  // lost: the station is reserved and sent its retry this cycle.
  const stored = parseAppliedAllocations(site.appliedAllocations);
  const read =
    stored == null
      ? null
      : withExpiredConfirmationWaits(
          stored,
          sinceSendMs == null || sinceSendMs >= LOAD_MANAGEMENT_CUT_CONFIRM_MS,
          nowMs,
        );
  const allocation = await sources.allocate(read);
  const {
    status,
    hierarchy,
    managed,
    reservedKw,
    allocations,
    baseKw,
    creditValidToMs,
    evseLimits,
    evseDefaults,
    connectorStations,
    retries,
    heldStations,
    storedLimits,
    holdRaises,
  } = allocation;
  const sessionStops = allocation.sessionStops ?? [];
  if (sessionStops.length > 0 && sources.stopSessions != null) {
    try {
      await sources.stopSessions(sessionStops);
    } catch (err: unknown) {
      log.warn({ err, siteId: site.siteId }, 'Session stops failed, retried next cycle');
    }
  }
  // The cycle counts and sends from the same view of the records as its allocation.
  const previous = withoutUnholdableCredits(read, managed);
  const connectorField = (stationDbId: string): Partial<AppliedAllocation> =>
    connectorStations.has(stationDbId) ? { method: 'evse_defaults' } : {};

  const previousById = new Map((previous ?? []).map((a) => [a.stationDbId, a]));
  const stationById = new Map(managed.map((s) => [s.id, s]));
  const creditValidTo = creditValidToMs != null ? new Date(creditValidToMs) : null;
  // Per-EVSE limits (TxProfiles) and the clears of the ones no longer due.
  const previousEvses = new Map(
    (previous ?? []).filter((a) => a.evses != null).map((a) => [a.stationDbId, a.evses ?? []]),
  );
  const planOwned = await sources.planOwnedSessions(evseLimits.size > 0 || previousEvses.size > 0);
  const evseCommands =
    planOwned == null ? [] : evseLimitCommands(evseLimits, stationById, previousEvses, planOwned);
  // A reserved station keeps the EVSE limits it holds: they still hold its
  // boxes while its station limit is unconfirmed or it is offline.
  const evseReleases =
    planOwned == null
      ? []
      : evseLimitReleases(
          new Map([...previousEvses].filter(([stationDbId]) => !reservedKw.has(stationDbId))),
          evseCommands,
          stationById,
          planOwned,
        );
  // The unit box TxDefaultProfiles, and the clears of the ones no longer due;
  // a reserved station keeps the defaults it holds.
  const previousDefaults = new Map(
    (previous ?? [])
      .filter((a) => a.evseDefaults != null)
      .map((a) => [a.stationDbId, a.evseDefaults ?? []]),
  );
  const defaultCommands = evseDefaultCommands(evseDefaults, stationById, previousDefaults);
  const defaultReleases = [
    ...evseDefaultReleases(
      new Map([...previousDefaults].filter(([stationDbId]) => !reservedKw.has(stationDbId))),
      defaultCommands,
      stationById,
    ),
    // A retired default whose clear was not confirmed is cleared again (a held
    // charging station is sent nothing, I10).
    // A station keeps them until its new limit is in force.
    // A retired default an EVSE gets a new default for is replaced by it (the same
    // profile id) and drops once that one is accepted; the others are cleared.
    ...retiredDefaultReleases(
      previous ?? [],
      stationById,
      heldStations,
      nowMs,
      new Set(reservedKw.keys()),
      new Set(defaultCommands.map((c) => `${c.stationDbId}:${String(c.value.evseNumber)}`)),
    ),
  ];
  // A TxProfile or TxDefaultProfile the station refused waits for its backoff:
  // it is not sent, and its entry keeps what was sent last (its kW and record),
  // so the box bound and the session cap read what the station may hold.
  const heldEvseOf = (c: EvseLimitCommand): AppliedEvseLimit | undefined =>
    previousEvses.get(c.stationDbId)?.find((e) => e.transactionId === c.limit.transactionId);
  const heldDefaultOf = (c: EvseDefaultCommand): AppliedEvseDefault | undefined =>
    previousDefaults.get(c.stationDbId)?.find((d) => d.evseNumber === c.value.evseNumber);
  const dueEvseCommands = evseCommands.filter((c) => !evseLimitInBackoff(heldEvseOf(c), nowMs));
  // A refusal backoff of a retired default of the EVSE (the same profile id) holds its new one too.
  const retiredDefaultOf = (c: EvseDefaultCommand): AppliedEvseDefault | undefined =>
    previousById
      .get(c.stationDbId)
      ?.retiredDefaults?.find((d) => d.evseNumber === c.value.evseNumber);
  const dueDefaultCommands = defaultCommands.filter(
    (c) =>
      !evseDefaultInBackoff(heldDefaultOf(c), nowMs) &&
      !evseDefaultInBackoff(retiredDefaultOf(c), nowMs),
  );
  const defaultsByStation = new Map<string, AppliedEvseDefault[]>();
  for (const command of defaultCommands) {
    const held = heldDefaultOf(command);
    const list = defaultsByStation.get(command.stationDbId) ?? [];
    list.push(held != null && evseDefaultInBackoff(held, nowMs) ? held : { ...command.value });
    defaultsByStation.set(command.stationDbId, list);
  }
  // A connector default whose id cannot be sent stays listed, never sent: it
  // counts at its EVSE rating (safety spec I8).
  for (const [stationDbId, values] of evseDefaults) {
    if (!connectorStations.has(stationDbId)) continue;
    const list = defaultsByStation.get(stationDbId) ?? [];
    for (const value of values) {
      if (!list.some((d) => d.evseNumber === value.evseNumber)) list.push({ ...value });
    }
    defaultsByStation.set(stationDbId, list);
  }
  const evsesByStation = new Map<string, AppliedEvseLimit[]>();
  for (const command of evseCommands) {
    const held = heldEvseOf(command);
    const list = evsesByStation.get(command.stationDbId) ?? [];
    list.push(
      held != null && evseLimitInBackoff(held, nowMs)
        ? held
        : appliedEvseLimit(command.limit, command.rateUnit),
    );
    evsesByStation.set(command.stationDbId, list);
  }
  // Each station keeps its state record (and refusals, credit, EVSE
  // records); the cycle writes only the allocation. The records change
  // through the send transitions of the claims.
  // The credit profile the station may still hold: its entry's, or the stored
  // one a station without an entry starts from.
  // A station that takes no stack level 2 profile refuses a credit profile
  // (K01), so it cannot hold one and has no unknown credit to clear (review M2).
  const takesNoCredit = new Set(managed.filter((s) => !takesCreditProfile(s)).map((s) => s.id));
  const heldCreditOf = (stationDbId: string): AppliedCredit | undefined => {
    const credit = stationCredit(
      previousById.get(stationDbId),
      storedLimits.get(stationDbId) ?? null,
    );
    return credit != null && takesNoCredit.has(stationDbId) && creditBoundUnknown(credit)
      ? undefined
      : credit;
  };
  const carriedCredit = (stationDbId: string): AppliedCredit | undefined => {
    const credit = heldCreditOf(stationDbId);
    return credit != null && creditMayHold(credit.until, nowMs) ? credit : undefined;
  };
  const carriedCreditField = (stationDbId: string): { credit?: AppliedCredit } => {
    const credit = carriedCredit(stationDbId);
    return credit != null ? { credit } : {};
  };
  const activeSessionIds = new Set(
    managed.flatMap((s) => (s.sessions ?? []).map((session) => session.sessionId)),
  );
  const carried = (stationDbId: string): Partial<AppliedAllocation> => {
    const prev = previousById.get(stationDbId);
    return {
      limit: stationLimitRecord(prev, storedLimits.get(stationDbId) ?? null),
      ...(prev?.rejectedUnits != null ? { rejectedUnits: prev.rejectedUnits } : {}),
      ...(prev?.acceptedUnits != null ? { acceptedUnits: prev.acceptedUnits } : {}),
      ...(prev?.retiredDefaults != null ? { retiredDefaults: prev.retiredDefaults } : {}),
      ...(prev?.retiredLimit != null ? { retiredLimit: prev.retiredLimit } : {}),
      ...carriedTxProfiles(prev),
      ...carriedSessionStops(prev, activeSessionIds),
      ...carriedCreditField(stationDbId),
    };
  };
  const applied: AppliedAllocation[] = [
    ...allocations.map((a) => {
      const base = baseKw.get(a.stationDbId);
      const evseEntries = evsesByStation.get(a.stationDbId);
      const defaultEntries = defaultsByStation.get(a.stationDbId);
      return {
        stationId: a.stationId,
        stationDbId: a.stationDbId,
        allocatedKw: a.allocatedKw,
        ...(base != null ? { allocatedBaseKw: base } : {}),
        ...carried(a.stationDbId),
        ...(evseEntries != null ? { evses: evseEntries } : {}),
        ...(defaultEntries != null ? { evseDefaults: defaultEntries } : {}),
        ...(a.phaseWeights != null ? { phaseWeights: a.phaseWeights } : {}),
        ...connectorField(a.stationDbId),
      } as AppliedAllocation;
    }),
    ...[...reservedKw].map(([stationDbId, allocatedKw]) => {
      // A retried station limited per EVSE records the TxProfiles sent with its
      // retry; it keeps the ones it holds for its other sessions.
      const sentEvses = evsesByStation.get(stationDbId) ?? [];
      const sentTx = new Set(sentEvses.map((e) => e.transactionId));
      const keptEvses = (previousEvses.get(stationDbId) ?? []).filter(
        (e) => !sentTx.has(e.transactionId),
      );
      const heldEvses = [...sentEvses, ...keptEvses];
      // A retried station on EVSE defaults records the defaults sent with its retry.
      const heldDefaults = connectorStations.has(stationDbId)
        ? (defaultsByStation.get(stationDbId) ?? previousDefaults.get(stationDbId))
        : previousDefaults.get(stationDbId);
      return {
        stationId: stationById.get(stationDbId)?.stationId ?? stationDbId,
        stationDbId,
        allocatedKw,
        reserved: true,
        ...carried(stationDbId),
        ...(heldEvses.length > 0 ? { evses: heldEvses } : {}),
        ...(heldDefaults != null && heldDefaults.length > 0
          ? { evseDefaults: [...heldDefaults] }
          : {}),
        ...connectorField(stationDbId),
      } as AppliedAllocation;
    }),
  ];

  // The credit profile of each station that gets one this send: its
  // credit limit until the readings end, or (a credit profile it may
  // still hold, no credit now) its limit until that profile ends, so a
  // lower limit replaces it at once (security case 334).
  // A station that may hold a credit profile of no known bound (no record, a
  // lost reply) gets no credit profile at all, only the clear of every id it may
  // hold, reserved stations included; a credit goes out again once that clear
  // resolved. Ids it cannot name leave it counted and uncleared.
  const creditLimits = new Map<string, CreditLimit>();
  const creditClears: { stationId: string; stationDbId: string; profileIds: number[] }[] = [];
  // The credit ids the allocation log recorded for the stations due a clear by
  // candidates; a failed read keeps those credits unknown this cycle.
  // Every online managed station, a reserved one whose retry is held included.
  const sent = new Set([...allocations, ...retries].map((a) => a.stationDbId));
  const retryIds = new Set(retries.map((r) => r.stationDbId));
  // A station on EVSE defaults gets no credit profile and no credit clear (D7).
  const creditCandidates = [
    ...allocations,
    ...retries,
    ...managed
      .filter((s) => s.isOnline && !sent.has(s.id))
      .map((s) => ({ stationId: s.stationId, stationDbId: s.id, allocatedKw: 0 })),
  ].filter((a) => !connectorStations.has(a.stationDbId) && !heldStations.has(a.stationDbId));
  const clearDueIds = creditCandidates
    .map((a) => a.stationDbId)
    .filter((id) => {
      const credit = heldCreditOf(id);
      return (
        credit != null &&
        creditBoundUnknown(credit) &&
        !creditSentIdKnown(credit) &&
        !creditRetryInBackoff(credit, nowMs) &&
        creditClearDue(credit, nowMs)
      );
    });
  let loggedCreditIds: Map<string, number[]> | null = new Map();
  if (clearDueIds.length > 0 && sources.creditProfileIds != null) {
    try {
      loggedCreditIds = await sources.creditProfileIds(
        clearDueIds,
        new Date(nowMs - CREDIT_PROFILE_MAX_HOLD_MS),
      );
    } catch (err: unknown) {
      log.warn(
        { err, siteId: site.siteId },
        'Credit profile ids of the allocation log not read, unknown credits stay counted',
      );
      loggedCreditIds = null;
    }
  }
  for (const a of creditCandidates) {
    const prev = previousById.get(a.stationDbId);
    const base = baseKw.get(a.stationDbId);
    const heldCredit = heldCreditOf(a.stationDbId);
    // A refused credit profile waits for its backoff; the station limit still goes out.
    // A replacement the station refused once is cleared by its id meanwhile.
    if (creditRetryInBackoff(heldCredit, nowMs)) {
      const station = stationById.get(a.stationDbId);
      if (
        heldCredit != null &&
        station != null &&
        !creditBoundUnknown(heldCredit) &&
        creditClearDue(heldCredit, nowMs)
      ) {
        creditClears.push({
          stationId: a.stationId,
          stationDbId: a.stationDbId,
          profileIds: creditClearProfileIds(heldCredit, station),
        });
      }
      continue;
    }
    const heldUnknown = heldCredit != null && creditBoundUnknown(heldCredit);
    if (heldUnknown) {
      const station = stationById.get(a.stationDbId);
      const knownIds = creditSentIdKnown(heldCredit) || loggedCreditIds != null;
      const profileIds =
        station != null && knownIds && creditClearDue(heldCredit, nowMs)
          ? creditClearProfileIds(heldCredit, station, loggedCreditIds?.get(a.stationDbId) ?? [])
          : null;
      if (profileIds != null) {
        creditClears.push({ stationId: a.stationId, stationDbId: a.stationDbId, profileIds });
      }
      continue;
    }
    // A station whose retry is held is sent nothing else.
    if (!sent.has(a.stationDbId)) continue;
    // A credit profile that may still hold, clock margin included, is replaced
    // at the new limit, so ending it is a cut the raises wait for. A profile
    // already past its end gets a replacement that ends after the margin.
    const heldUntil =
      heldCredit != null && creditMayHold(heldCredit.until, nowMs)
        ? new Date(
            Math.max(Date.parse(heldCredit.until), nowMs + CREDIT_CLOCK_MARGIN_MS),
          ).toISOString()
        : null;
    const validTo =
      base != null && creditValidTo != null
        ? creditValidTo
        : heldUntil != null
          ? new Date(heldUntil)
          : null;
    if (validTo == null) continue;
    const previousBaseKw = baseMightKw(prev, storedLimits.get(a.stationDbId) ?? null);
    // A reserved station's retry never raises the credit profile it may hold: the
    // replacement is at most what that profile might enforce, which counts at
    // least at the station's session floors, so it never goes below them (I11).
    const creditMight =
      retryIds.has(a.stationDbId) && heldCredit != null ? creditMightKw(heldCredit) : null;
    const creditStation = stationById.get(a.stationDbId);
    const heldCreditKw =
      creditMight != null && creditStation != null
        ? countedLimitKw(creditStation, creditMight)
        : creditMight;
    creditLimits.set(a.stationDbId, {
      baseKw: base ?? a.allocatedKw,
      ...(heldCreditKw != null ? { maxCreditKw: heldCreditKw } : {}),
      ...(previousBaseKw != null ? { previousBaseKw } : {}),
      validTo,
    });
  }

  // A station on EVSE defaults whose defaults are all in force clears the
  // station limit of its earlier method (not a held one, I10).
  const limitClears = managed
    .filter(
      (s) =>
        s.isOnline &&
        connectorStations.has(s.id) &&
        !heldStations.has(s.id) &&
        retiredLimitClearDue(previousById.get(s.id), nowMs),
    )
    .map((s) => ({
      stationId: s.stationId,
      stationDbId: s.id,
      // A credit profile ends by its validTo and stays counted by its own record.
      profileIds: [s.profileId],
    }));

  // A TxProfile a station on EVSE defaults may still hold is cleared by its
  // exact id (safety spec I8d), on the station limit only once its transaction
  // ended (the ledger stays bounded, review L2), never to a held station (I10).
  const txProfileClears = managed
    .filter((s) => s.isOnline && !heldStations.has(s.id))
    .map((s) => ({
      stationId: s.stationId,
      stationDbId: s.id,
      profileIds: txProfileClearsDue(
        previousById.get(s.id),
        nowMs,
        new Set((s.sessions ?? []).map((session) => session.transactionId)),
      ).map((t) => t.profileId),
    }))
    .filter((c) => c.profileIds.length > 0);

  // Stations that had a limit and are no longer managed (unassigned from
  // their circuit, moved to another site): remove the limit.
  const managedIds = new Set(managed.map((s) => s.id));
  const released = (previous ?? []).filter((a) => !managedIds.has(a.stationDbId));
  if (sources.recordHeld != null) {
    try {
      // An offline station is neither held nor released: a flap keeps its held time.
      await sources.recordHeld(
        [
          ...managed.filter((s) => s.isOnline).map((s) => s.id),
          ...released.map((a) => a.stationDbId),
        ],
        // The held-while-charging alert covers I10 holds, not an idle Charging Limit Check.
        [...heldStations].filter((id) => {
          const station = stationById.get(id);
          return station == null || !heldForLimitCheck(station) || mayBeCharging(station);
        }),
        now,
      );
    } catch (err: unknown) {
      log.warn({ err, siteId: site.siteId }, 'Held charging stations not recorded');
    }
  }
  if (sources.recordBreach != null) {
    await sources.recordBreach(allocation.unboundBreaches ?? [], now);
  }

  const changed = previous == null || allocationKey(applied) !== allocationKey(previous);
  // An online station with a limit not confirmed (reserved, awaiting or lost)
  // is sent its limits every cycle until it answers, once the last send's
  // confirmation wait has passed, so a call still in flight is not sent twice.
  const unconfirmed =
    retries.length > 0 ||
    managed.some(
      (s) =>
        s.isOnline && !heldStations.has(s.id) && hasUnconfirmedLimit(previousById.get(s.id), nowMs),
    );
  const due =
    sinceSendMs == null ||
    sinceSendMs >= LOAD_MANAGEMENT_REFRESH_MS ||
    (unconfirmed && sinceSendMs >= LOAD_MANAGEMENT_CUT_CONFIRM_MS);
  const header: Omit<LoadAllocationHeader, 'kind'> = {
    ...summarizeSiteCapacity(hierarchy, reservedKw),
    totalDrawKw: status.totalDrawKw,
    strategy: site.strategy,
  };
  const planProfiles = (): Promise<void> => sources.planProfiles(allocation);
  if (
    !changed &&
    !due &&
    released.length === 0 &&
    creditClears.length === 0 &&
    limitClears.length === 0 &&
    txProfileClears.length === 0
  ) {
    await refreshCreditProfiles(
      site.siteId,
      allocations,
      applied,
      previousById,
      creditLimits,
      creditValidToMs,
      hierarchy,
      now,
      log,
      { header, stations: stationById },
      storedLimits,
    );
    await planProfiles();
    return { logFailures };
  }

  // A reserved online station is sent its retry limit (fitted with the
  // other reserved stations in the allocation pass), in a unit it has not
  // rejected: once it accepts, the next cycle allocates it like the others.
  const rejected = swappableRejectedUnits(applied, stationById);
  // A station on EVSE defaults is sent its TxDefaultProfiles only.
  const toSend = [...allocations, ...retries].filter((a) => !connectorStations.has(a.stationDbId));
  // What each station might enforce, so cuts go out before raises.
  const previousKw = mightMap(applied, previousById, storedLimits, nowMs);
  const send = prepareAllocationSend(toSend, now, stationRates(hierarchy, rejected), previousKw, {
    credit: creditLimits,
    creditClears,
    limitClears,
    txProfileClears,
    evse: dueEvseCommands,
    evseReleases,
    evseDefaults: dueDefaultCommands,
    defaultReleases,
    // A reserved station on EVSE defaults still awaits its default cuts before
    // its raises: its reservation holds the nodes, not its unit boxes.
    reserved: new Set(retries.map((r) => r.stationDbId).filter((id) => !connectorStations.has(id))),
  });

  // The stations no longer managed stay listed until their clear went out.
  const entriesToStore = [...applied, ...released];
  const { claimed, outcome } = await runLimitSend({
    siteId: site.siteId,
    applied: entriesToStore,
    send,
    nowMs,
    appliedAt: now,
    waitsExpired: sinceSendMs == null || sinceSendMs >= LOAD_MANAGEMENT_CUT_CONFIRM_MS,
    withoutCredit: stationsWithoutCredit(managed),
    header: { ...header, kind: changed ? 'change' : 'refresh' },
    logEntries: allocationSendEntries(send, {
      stations: stationById,
      reservedRetries: new Set(retries.map((r) => r.stationDbId)),
      refresh: !changed,
    }),
    holdRaises,
    counted: countedLimits(applied, previousById, storedLimits, nowMs),
    log,
    onLogFailure: (err) => {
      logFailures += 1;
      log.warn(
        { err, siteId: site.siteId },
        'Load allocation log write failed, the limits go out unlogged',
      );
    },
  });
  if (!claimed || outcome == null) return { logFailures };
  const cleared =
    released.length === 0 ? true : await sources.clearProfiles(released.map((a) => a.stationId));
  if (cleared && released.length > 0) {
    const releasedIds = new Set(released.map((a) => a.stationDbId));
    try {
      await writeLoadManagementRecords(client, site.siteId, (locked) =>
        (parseAppliedAllocations(locked) ?? []).filter((e) => !releasedIds.has(e.stationDbId)),
      );
    } catch (err: unknown) {
      log.warn(
        { err, siteId: site.siteId },
        'Released stations not removed, kept for the next cycle',
      );
    }
  } else if (!cleared) {
    try {
      await writeLoadManagementRecords(
        client,
        site.siteId,
        (locked) => parseAppliedAllocations(locked) ?? [],
        {
          nullAppliedAt: true,
        },
      );
    } catch (err: unknown) {
      log.warn({ err, siteId: site.siteId }, 'Load management resend not scheduled');
    }
  }

  // Turned off while this cycle sent: the clear of the PUT can reach a
  // station before this cycle's limit, which would then stay. Clear the
  // stations just sent again.
  const sentTo = [...allocations, ...retries];
  if (sentTo.length > 0) {
    if (!(await sources.isEnabled())) {
      await sources.clearProfiles(sentTo.map((a) => a.stationId));
      log.info(
        { siteId: site.siteId, stationCount: sentTo.length },
        'Load management turned off during the cycle, limits cleared again',
      );
      return { logFailures };
    }
  }

  // The station limits went out first.
  await planProfiles();

  log.info(
    {
      siteId: site.siteId,
      strategy: site.strategy,
      totalDrawKw: status.totalDrawKw,
      stationCount: allocations.length,
      reservedCount: reservedKw.size,
      retryCount: retries.length,
      releasedCount: released.length,
      changed,
    },
    changed ? 'Load management cycle applied' : 'Load management allocations refreshed',
  );
  return { logFailures };
}

export async function runLoadManagementCycle(
  log: ServiceLogger,
  targetSiteId?: string,
  options: {
    /** ENERGY_ASSETS_ALLOW_SIMULATED of the worker (owner decision D13). */
    allowSimulatedEnergyAssets?: boolean;
    /** The notification template folders; with them, held charging stations are alerted. */
    templatesDirs?: string[];
  } = {},
): Promise<{ failedSites: number; logFailures: number }> {
  let failedSites = 0;
  let logFailures = 0;
  const conditions = [eq(siteLoadManagement.isEnabled, true)];
  if (targetSiteId != null) {
    conditions.push(eq(siteLoadManagement.siteId, targetSiteId));
  }
  const enabledSites = await db
    .select({
      siteId: siteLoadManagement.siteId,
      strategy: siteLoadManagement.strategy,
      appliedAllocations: siteLoadManagement.appliedAllocations,
      appliedAt: siteLoadManagement.appliedAt,
    })
    .from(siteLoadManagement)
    .where(and(...conditions));

  const clockOffsetMs = enabledSites.length > 0 ? await databaseClockOffsetMs(log) : 0;
  for (const site of enabledSites) {
    try {
      const result = await runSiteLoadManagement(
        site,
        log,
        siteCycleSources(
          site,
          log,
          options.allowSimulatedEnergyAssets === true,
          clockOffsetMs,
          options.templatesDirs,
        ),
      );
      logFailures += result.logFailures;
      if (options.templatesDirs != null) {
        await alertHeldStations(
          site.siteId,
          log,
          options.templatesDirs,
          new Date(Date.now() + clockOffsetMs),
        );
      }
    } catch (err: unknown) {
      failedSites += 1;
      log.error({ err, siteId: site.siteId }, 'Load management cycle failed');
    }
  }
  return { failedSites, logFailures };
}
