// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one writer of a site's load management tree: the `panels`,
// `circuits` and `transformers` tables and the panel transformer link
// (`panels.transformer_id`). The routes and the seeds call it; every
// write records the site `load_management_changed` audit row in the caller's
// name (fail-open, writeAudit). A panel delete also unassigns the site's
// stations from the panel's circuits, and a circuit delete from the circuit,
// before the row goes (the database cascades the circuits and unmanaged
// loads). A panel whose voltage or phases change recomputes the capacity of
// its circuits, and a panel that is no longer three-phase clears the phase
// connections of its sub-panels.
//
// Transformers: the writer computes `max_continuous_kw` (rated kVA x power
// factor x loading limit, `computeTransformerCapacityKw`) on every write, and
// refuses (LoadTreeValidationError, 400 VALIDATION_ERROR with `field`) a link
// that breaks the tree rules: a panel names only a rated transformer of its
// site; a top-level panel only a `service` transformer; a sub-panel only a
// `step_down` transformer fed from its parent panel. A transformer delete
// unlinks its panels first; a panel delete takes the step-down units it feeds
// with it (foreign key cascade, listed in the audit row).
//
// Station Unit budgets (`station_unit_load_budgets`): a budget goes on a unit
// of a station of the site whose EVSEs are all AC or all DC, of that kind; an
// AC budget without phases takes the conductor phases of the station circuit.
// Its Continuous Load (%) is 50 to 100 or null (the site country default); an
// AC budget must leave at least 6 A of continuous current. Every connector of
// the unit needs the value the budget counts it by (`missesUnitRatingValue`).
//
// Seeds insert rows with fixed ids only while the id is free (`ifMissing`: no
// row written and no audit when it exists), and move a row of an earlier plan
// only while it still holds what that plan seeded (`onlyIf`: no audit when no
// row changed).

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { circuitConductorPhases, evseChargingKind, missesUnitRatingValue } from '@evtivity/lib';
import {
  type ContinuousLoad,
  continuousLoad,
  continuousRating,
  UNIT_BUDGET_MIN_AC_A,
  UNIT_BUDGET_MIN_CONTINUOUS_AC_A,
} from '@evtivity/load-rules/load-allocation';
import { db } from '../config.js';
import {
  panels,
  circuits,
  siteLoadManagement,
  stationUnitLoadBudgets,
} from '../schema/load-management.js';
import { chargingStations, connectors, evses, sites, stationUnits } from '../schema/assets.js';
import { chargingSessions } from '../schema/charging.js';
import {
  allocationsAfterMethodChange,
  EVSE_MODE_UNIT_BOX_METHOD,
  isWholeStationMethod,
} from './load-management-state.js';
import {
  assertContinuousLoadPercent,
  type LoadTreeWriteContext,
  LoadTreeValidationError,
  readSiteCountry,
  writeTreeAudit,
} from './load-management-tree.js';

export type UnitLoadBudgetRow = typeof stationUnitLoadBudgets.$inferSelect;

/** A whole unit budget: AC in A per phase, DC in kW. */
type UnitLoadBudgetInput =
  | {
      kind: 'ac';
      maxCurrentA: number;
      phases?: 1 | 3 | null;
      continuousLoadPercent?: number | null;
    }
  | { kind: 'dc'; maxPowerKw: number; continuousLoadPercent?: number | null };

/**
 * A change of a unit budget. A field left out keeps what the unit holds. On a
 * unit without a budget, and for a budget of the other kind, the rating is
 * needed and the phases come from the circuit.
 */
export interface UnitLoadBudgetChange {
  kind?: 'ac' | 'dc' | undefined;
  maxCurrentA?: number | undefined;
  /** Null: the phases of the circuit. */
  phases?: 1 | 3 | null | undefined;
  maxPowerKw?: number | undefined;
  /** Null: the default of the site country. */
  continuousLoadPercent?: number | null | undefined;
}

/** A unit budget as the audit row and the routes show it. */
export interface UnitLoadBudgetView {
  unitId: string;
  stationId: string;
  kind: 'ac' | 'dc';
  maxCurrentA: number | null;
  phases: number | null;
  maxPowerKw: number | null;
  /** Continuous Load (%) set on the box, 50 to 100; null: the site country default. */
  continuousLoadPercent: number | null;
}

/** A unit budget with the Continuous Load (%) in force (set, else the site country default). */
export type UnitLoadBudgetReading = UnitLoadBudgetView & { continuousLoad: ContinuousLoad };

export type UnitBudgetRefusal =
  | 'station_not_found'
  | 'unit_not_found'
  | 'mixed_unit'
  | 'kind_mismatch'
  | 'active_session';

export type UnitBudgetWriteResult =
  | {
      ok: true;
      budget: UnitLoadBudgetView;
      changed: boolean;
      /** Set when the first budget of a station balanced per EVSE moved its method to EVSE Default Limits level 1. */
      loadLimitMethod?: { before: string | null; after: string };
    }
  | { ok: false; reason: UnitBudgetRefusal }
  /** The EVSEs with a connector without the value the budget counts it by. */
  | { ok: false; reason: 'rating_missing'; evseNumbers: number[] };

export type UnitBudgetClearResult =
  | { ok: true; removed: boolean }
  | { ok: false; reason: 'station_not_found' | 'unit_not_found' };

type TreeTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function unitLoadBudgetView(row: UnitLoadBudgetRow): UnitLoadBudgetView {
  return {
    unitId: row.unitId,
    stationId: row.stationId,
    kind: row.kind === 'dc' ? 'dc' : 'ac',
    maxCurrentA: row.maxCurrentA == null ? null : Number(row.maxCurrentA),
    phases: row.phases,
    maxPowerKw: row.maxPowerKw == null ? null : Number(row.maxPowerKw),
    continuousLoadPercent: row.continuousLoadPercent,
  };
}

/**
 * The charging kind of a unit from the in-service connectors of its in-service
 * EVSEs: `ac` or `dc` when every EVSE with a typed connector is that kind,
 * `mixed` when they differ (or one EVSE holds both), null when none is typed.
 */
export async function unitChargingKind(
  tx: TreeTx | typeof db,
  unitId: string,
): Promise<'ac' | 'dc' | 'mixed' | null> {
  const rows = await tx
    .select({
      evseId: evses.id,
      connectorType: connectors.connectorType,
      maxPowerKw: connectors.maxPowerKw,
    })
    .from(evses)
    .innerJoin(connectors, eq(connectors.evseId, evses.id))
    .where(and(eq(evses.unitId, unitId), isNull(evses.retiredAt), isNull(connectors.retiredAt)));
  const byEvse = new Map<
    string,
    Array<{ connectorType: string | null; maxPowerKw: string | null }>
  >();
  for (const row of rows) {
    const list = byEvse.get(row.evseId) ?? [];
    list.push({ connectorType: row.connectorType, maxPowerKw: row.maxPowerKw });
    byEvse.set(row.evseId, list);
  }
  let kind: 'ac' | 'dc' | 'mixed' | null = null;
  for (const list of byEvse.values()) {
    const evseKind = evseChargingKind(list);
    if (evseKind == null) continue;
    if (evseKind === 'mixed' || (kind != null && kind !== evseKind)) return 'mixed';
    kind = evseKind;
  }
  return kind;
}

/**
 * The numbers of the given in-service EVSEs that have an in-service connector
 * without the value a budget of this kind counts it by.
 */
export async function evsesWithoutUnitRating(
  tx: TreeTx,
  budgetKind: 'ac' | 'dc',
  evseIds: readonly string[],
): Promise<number[]> {
  if (evseIds.length === 0) return [];
  const rows = await tx
    .select({
      evseNumber: evses.evseId,
      maxPowerKw: connectors.maxPowerKw,
      maxCurrentAmps: connectors.maxCurrentAmps,
    })
    .from(evses)
    .innerJoin(connectors, eq(connectors.evseId, evses.id))
    .where(
      and(inArray(evses.id, [...evseIds]), isNull(evses.retiredAt), isNull(connectors.retiredAt)),
    );
  return evseNumbersWithoutRating(rows.map((row) => ({ ...row, kind: budgetKind })));
}

function evseNumbersWithoutRating(
  rows: ReadonlyArray<{
    kind: 'ac' | 'dc';
    evseNumber: number;
    maxPowerKw: string | null;
    maxCurrentAmps: number | null;
  }>,
): number[] {
  const missing = rows.filter((row) => missesUnitRatingValue(row.kind, row));
  return [...new Set(missing.map((row) => row.evseNumber))].sort((a, b) => a - b);
}

/** A unit with a budget and EVSEs that lack the value the budget counts them by. */
export interface UnitWithoutRatings {
  /** Station row id. */
  stationDbId: string;
  /** OCPP station identifier. */
  stationId: string;
  unitId: string;
  unitName: string;
  evseNumbers: number[];
}

/** The units of the stations whose budget may not be held, because an EVSE lacks its value. */
export async function readUnitsWithoutRatings(
  stationIds: readonly string[],
): Promise<UnitWithoutRatings[]> {
  if (stationIds.length === 0) return [];
  const rows = await db
    .select({
      stationDbId: stationUnitLoadBudgets.stationId,
      stationId: chargingStations.stationId,
      unitId: stationUnitLoadBudgets.unitId,
      unitName: stationUnits.name,
      kind: stationUnitLoadBudgets.kind,
      evseNumber: evses.evseId,
      maxPowerKw: connectors.maxPowerKw,
      maxCurrentAmps: connectors.maxCurrentAmps,
    })
    .from(stationUnitLoadBudgets)
    .innerJoin(stationUnits, eq(stationUnits.id, stationUnitLoadBudgets.unitId))
    .innerJoin(chargingStations, eq(chargingStations.id, stationUnitLoadBudgets.stationId))
    .innerJoin(evses, eq(evses.unitId, stationUnitLoadBudgets.unitId))
    .innerJoin(connectors, eq(connectors.evseId, evses.id))
    .where(
      and(
        inArray(stationUnitLoadBudgets.stationId, [...stationIds]),
        isNull(evses.retiredAt),
        isNull(connectors.retiredAt),
      ),
    )
    .orderBy(chargingStations.stationId, stationUnits.sortOrder, stationUnits.name);
  const byUnit = new Map<string, typeof rows>();
  for (const row of rows) byUnit.set(row.unitId, [...(byUnit.get(row.unitId) ?? []), row]);
  return [...byUnit.values()].flatMap((unitRows) => {
    const [first] = unitRows;
    const evseNumbers = evseNumbersWithoutRating(
      unitRows.map((row) => ({ ...row, kind: row.kind === 'dc' ? 'dc' : 'ac' })),
    );
    if (first == null || evseNumbers.length === 0) return [];
    const { stationDbId, stationId, unitId, unitName } = first;
    return [{ stationDbId, stationId, unitId, unitName, evseNumbers }];
  });
}

interface LockedStation {
  circuitId: string | null;
  stationOcppId: string;
  loadLimitMethod: string | null;
  loadBalancingMode: string;
}

/**
 * The method a station takes when its first unit box budget lands: EVSE
 * Default Limits level 1 for a station balanced per EVSE on the Whole-Station
 * Limit, refused while it charges (a method change sends clears). Null when
 * nothing changes. Runs under the station row lock.
 */
async function evseModeMethodOnFirstBudget(
  tx: TreeTx,
  station: LockedStation,
  stationId: string,
): Promise<{ before: string | null; after: string } | 'active_session' | null> {
  if (station.loadBalancingMode !== 'evse' || !isWholeStationMethod(station.loadLimitMethod)) {
    return null;
  }
  const [budget] = await tx
    .select({ unitId: stationUnitLoadBudgets.unitId })
    .from(stationUnitLoadBudgets)
    .where(eq(stationUnitLoadBudgets.stationId, stationId))
    .limit(1);
  if (budget != null) return null;
  const [active] = await tx
    .select({ id: chargingSessions.id })
    .from(chargingSessions)
    .where(and(eq(chargingSessions.stationId, stationId), eq(chargingSessions.status, 'active')))
    .limit(1);
  if (active != null) return 'active_session';
  return { before: station.loadLimitMethod, after: EVSE_MODE_UNIT_BOX_METHOD };
}

async function lockSiteStation(
  tx: TreeTx,
  siteId: string,
  stationId: string,
): Promise<LockedStation | null> {
  const [station] = await tx
    .select({
      circuitId: chargingStations.circuitId,
      stationOcppId: chargingStations.stationId,
      loadLimitMethod: chargingStations.loadLimitMethod,
      loadBalancingMode: chargingStations.loadBalancingMode,
    })
    .from(chargingStations)
    .where(and(eq(chargingStations.id, stationId), eq(chargingStations.siteId, siteId)))
    .for('update');
  return station ?? null;
}

async function stationUnitName(
  tx: TreeTx,
  stationId: string,
  unitId: string,
): Promise<string | null> {
  const [unit] = await tx
    .select({ name: stationUnits.name })
    .from(stationUnits)
    .where(and(eq(stationUnits.id, unitId), eq(stationUnits.stationId, stationId)));
  return unit?.name ?? null;
}

/** The phases an AC unit budget takes by default: 3 on a three-phase circuit, else 1; null without a circuit. */
export async function circuitPhaseDefault(
  tx: TreeTx | typeof db,
  circuitId: string | null,
): Promise<1 | 3 | null> {
  if (circuitId == null) return null;
  const [row] = await tx
    .select({ phaseConnections: circuits.phaseConnections, panelPhases: panels.phases })
    .from(circuits)
    .innerJoin(panels, eq(panels.id, circuits.panelId))
    .where(eq(circuits.id, circuitId));
  if (row == null) return null;
  return circuitConductorPhases(row.phaseConnections, row.panelPhases) >= 3 ? 3 : 1;
}

function sameBudget(a: UnitLoadBudgetView | null, b: UnitLoadBudgetView): boolean {
  return (
    a != null &&
    a.kind === b.kind &&
    a.maxCurrentA === b.maxCurrentA &&
    a.phases === b.phases &&
    a.maxPowerKw === b.maxPowerKw &&
    a.continuousLoadPercent === b.continuousLoadPercent
  );
}

/**
 * The whole budget a change leaves, read from the budget stored under the
 * station row lock. Refuses one that misses its rating or names a field of the
 * other kind, so a change of a budget somebody removed or replaced meanwhile
 * never makes one from half a record.
 */
function budgetAfterChange(
  stored: UnitLoadBudgetView | null,
  change: UnitLoadBudgetChange,
): UnitLoadBudgetInput {
  const refuse = (field: string, message: string): never => {
    throw new LoadTreeValidationError(message, field);
  };
  const kind = change.kind ?? stored?.kind;
  const kept = stored != null && stored.kind === kind ? stored : null;
  const continuousLoadPercent =
    change.continuousLoadPercent === undefined
      ? (stored?.continuousLoadPercent ?? null)
      : change.continuousLoadPercent;
  if (kind == null) {
    return refuse('kind', 'The unit has no budget: a new one needs its kind and its rating');
  }
  if (kind === 'ac') {
    if (change.maxPowerKw !== undefined) {
      return refuse('maxPowerKw', 'An AC budget takes no maxPowerKw');
    }
    const maxCurrentA = change.maxCurrentA ?? kept?.maxCurrentA;
    if (maxCurrentA == null) return refuse('maxCurrentA', 'An AC budget needs maxCurrentA');
    const phases = change.phases === undefined ? (kept?.phases ?? null) : change.phases;
    return {
      kind,
      maxCurrentA,
      phases: phases === 1 || phases === 3 ? phases : null,
      continuousLoadPercent,
    };
  }
  if (change.maxCurrentA !== undefined) {
    return refuse('maxCurrentA', 'A DC budget takes no maxCurrentA');
  }
  if (change.phases != null) return refuse('phases', 'A DC budget takes no phases');
  const maxPowerKw = change.maxPowerKw ?? kept?.maxPowerKw;
  if (maxPowerKw == null) return refuse('maxPowerKw', 'A DC budget needs maxPowerKw');
  return { kind, maxPowerKw, continuousLoadPercent };
}

/**
 * Changes the budget of a unit of a station of the site, under the station row
 * lock the unit writer takes. A field left out keeps its stored value, and the
 * rules check the whole budget that results. Refuses a station of another site, a unit of
 * another station, a unit whose EVSEs mix AC and DC and a budget of the other
 * kind, and a unit with an EVSE that lacks the value the budget counts it by
 * (`rating_missing`); an AC budget without phases takes the circuit's (else refused with
 * LoadTreeValidationError on `phases`). Writing the same budget again changes
 * and audits nothing.
 */
export async function setUnitLoadBudget(
  input: { siteId: string; stationId: string; unitId: string; budget: UnitLoadBudgetChange },
  ctx: LoadTreeWriteContext,
): Promise<UnitBudgetWriteResult> {
  const { siteId, stationId, unitId } = input;
  const outcome = await db.transaction(async (tx) => {
    // The site row first, the lock order of every station event and method writer.
    const [site] = await tx
      .select({
        appliedAllocations: siteLoadManagement.appliedAllocations,
        nowMs: sql<number>`(extract(epoch FROM now()) * 1000)::float8`,
      })
      .from(siteLoadManagement)
      .where(eq(siteLoadManagement.siteId, siteId))
      .for('update');
    const station = await lockSiteStation(tx, siteId, stationId);
    if (station == null) return { ok: false as const, reason: 'station_not_found' as const };
    const unitName = await stationUnitName(tx, stationId, unitId);
    if (unitName == null) return { ok: false as const, reason: 'unit_not_found' as const };
    const kind = await unitChargingKind(tx, unitId);
    if (kind === 'mixed') return { ok: false as const, reason: 'mixed_unit' as const };
    // Read after the station lock: every writer of a unit budget holds it.
    const [previousRow] = await tx
      .select()
      .from(stationUnitLoadBudgets)
      .where(eq(stationUnitLoadBudgets.unitId, unitId));
    const previous = previousRow == null ? null : unitLoadBudgetView(previousRow);
    const budget = budgetAfterChange(previous, input.budget);
    if (kind != null && kind !== budget.kind) {
      return { ok: false as const, reason: 'kind_mismatch' as const };
    }
    // The EVSE rows stay locked until the budget is stored: a change of a
    // connector value takes the same lock, so of two at once one sees the other.
    const unitEvses = await tx
      .select({ id: evses.id })
      .from(evses)
      .where(eq(evses.unitId, unitId))
      .orderBy(evses.id)
      .for('no key update');
    const evseNumbers = await evsesWithoutUnitRating(
      tx,
      budget.kind,
      unitEvses.map((e) => e.id),
    );
    if (evseNumbers.length > 0) {
      return { ok: false as const, reason: 'rating_missing' as const, evseNumbers };
    }
    assertContinuousLoadPercent(budget.continuousLoadPercent);
    let phases: 1 | 3 | null = null;
    if (budget.kind === 'ac') {
      const { percent } = continuousLoad(
        budget.continuousLoadPercent,
        await readSiteCountry(siteId, tx),
      );
      if (
        !(budget.maxCurrentA >= UNIT_BUDGET_MIN_AC_A) ||
        continuousRating(budget.maxCurrentA, percent) < UNIT_BUDGET_MIN_CONTINUOUS_AC_A
      ) {
        const minimumA = Math.max(
          UNIT_BUDGET_MIN_AC_A,
          Math.ceil((UNIT_BUDGET_MIN_CONTINUOUS_AC_A * 1000) / percent) / 10,
        );
        throw new LoadTreeValidationError(
          `The Fuse Rating must be at least ${String(minimumA)} A per phase: at a Continuous Load of ${String(percent)} percent the fuse must leave the ${String(UNIT_BUDGET_MIN_CONTINUOUS_AC_A)} A a car needs`,
          'maxCurrentA',
          { code: 'UNIT_LOAD_BUDGET_TOO_LOW', values: { minimumA, percent } },
        );
      }
      phases = budget.phases ?? (await circuitPhaseDefault(tx, station.circuitId));
      if (phases == null) {
        throw new LoadTreeValidationError(
          'The station is on no circuit: select the phases of the unit',
          'phases',
        );
      }
    }
    const values = {
      kind: budget.kind,
      maxCurrentA: budget.kind === 'ac' ? budget.maxCurrentA.toFixed(1) : null,
      phases,
      maxPowerKw: budget.kind === 'dc' ? budget.maxPowerKw.toFixed(2) : null,
      continuousLoadPercent: budget.continuousLoadPercent ?? null,
    };
    const methodChange = await evseModeMethodOnFirstBudget(tx, station, stationId);
    if (methodChange === 'active_session') {
      return { ok: false as const, reason: 'active_session' as const };
    }
    if (methodChange != null) {
      await tx
        .update(chargingStations)
        .set({ loadLimitMethod: methodChange.after, updatedAt: new Date() })
        .where(eq(chargingStations.id, stationId));
      if (site != null) {
        const { next, changed } = allocationsAfterMethodChange(
          site.appliedAllocations,
          { stationUuid: stationId, stationId: station.stationOcppId },
          methodChange.after,
          site.nowMs,
        );
        await tx
          .update(siteLoadManagement)
          .set(changed ? { appliedAllocations: next, appliedAt: null } : { appliedAt: null })
          .where(eq(siteLoadManagement.siteId, siteId));
      }
    }
    const [written] = await tx
      .insert(stationUnitLoadBudgets)
      .values({ unitId, stationId, ...values })
      .onConflictDoUpdate({
        target: stationUnitLoadBudgets.unitId,
        set: { ...values, updatedAt: new Date() },
      })
      .returning();
    if (written == null) throw new Error('Unit load budget not written');
    const after = unitLoadBudgetView(written);
    return { ok: true as const, budget: after, previous, unitName, methodChange };
  });
  if (!outcome.ok) return outcome;
  const changed = !sameBudget(outcome.previous, outcome.budget);
  const method = outcome.methodChange ?? undefined;
  if (changed) {
    await writeTreeAudit(siteId, ctx, {
      before: {
        unitBudget: outcome.previous,
        ...(method == null ? {} : { loadLimitMethod: method.before }),
      },
      after: {
        unitBudget: outcome.budget,
        ...(method == null ? {} : { loadLimitMethod: method.after }),
      },
      notes:
        method == null
          ? `unit load budget set: ${outcome.unitName}`
          : `unit load budget set: ${outcome.unitName}, load limit method set to EVSE Default Limits level 1`,
    });
  }
  return {
    ok: true,
    budget: outcome.budget,
    changed,
    ...(method == null ? {} : { loadLimitMethod: method }),
  };
}

/** Removes the budget of a unit of a station of the site; audited only when one existed. */
export async function clearUnitLoadBudget(
  input: { siteId: string; stationId: string; unitId: string },
  ctx: LoadTreeWriteContext,
): Promise<UnitBudgetClearResult> {
  const { siteId, stationId, unitId } = input;
  const outcome = await db.transaction(async (tx) => {
    const station = await lockSiteStation(tx, siteId, stationId);
    if (station == null) return { ok: false as const, reason: 'station_not_found' as const };
    const unitName = await stationUnitName(tx, stationId, unitId);
    if (unitName == null) return { ok: false as const, reason: 'unit_not_found' as const };
    const [removed] = await tx
      .delete(stationUnitLoadBudgets)
      .where(
        and(
          eq(stationUnitLoadBudgets.unitId, unitId),
          eq(stationUnitLoadBudgets.stationId, stationId),
        ),
      )
      .returning();
    return {
      ok: true as const,
      removed: removed == null ? null : unitLoadBudgetView(removed),
      unitName,
    };
  });
  if (!outcome.ok) return outcome;
  if (outcome.removed != null) {
    await writeTreeAudit(siteId, ctx, {
      before: { unitBudget: outcome.removed },
      after: { unitBudget: null },
      notes: `unit load budget removed: ${outcome.unitName}`,
    });
  }
  return { ok: true, removed: outcome.removed != null };
}

/** The budgets of the units of the given stations. */
export async function readUnitLoadBudgets(
  stationIds: readonly string[],
): Promise<UnitLoadBudgetReading[]> {
  if (stationIds.length === 0) return [];
  const rows = await db
    .select({ budget: stationUnitLoadBudgets, country: sites.country })
    .from(stationUnitLoadBudgets)
    .innerJoin(chargingStations, eq(chargingStations.id, stationUnitLoadBudgets.stationId))
    .leftJoin(sites, eq(sites.id, chargingStations.siteId))
    .where(inArray(stationUnitLoadBudgets.stationId, [...stationIds]));
  return rows.map((row) => ({
    ...unitLoadBudgetView(row.budget),
    continuousLoad: continuousLoad(row.budget.continuousLoadPercent, row.country),
  }));
}
