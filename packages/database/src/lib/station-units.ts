// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one writer of `station_units` and `evses.unit_id`. A unit is a physical
// charger box (a master or an extender) under one OCPP station: a CSMS
// grouping of the station's EVSEs, with no protocol meaning. Every write locks
// the station row first, so concurrent edits of one station run one after the
// other, and checks that an EVSE and a unit belong to the same station (the
// composite foreign key fk_evses_unit_same_station refuses it too). The
// service in the API audits and announces each change; this module only
// writes and returns what changed.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { evseChargingKind } from '@evtivity/lib';
import { db } from '../config.js';
import { chargingStations, connectors, evses, stationUnits } from '../schema/assets.js';
import { stationUnitLoadBudgets } from '../schema/load-management.js';
import { evsesWithoutUnitRating } from './load-management-unit-budgets.js';
import { pgErrorCode, PG_UNIQUE_VIOLATION } from './pg-errors.js';
import { stationUnitsFeatureOnInTx } from './station-units-setting.js';

/** The most units one station holds. */
export const STATION_UNITS_MAX = 64;
/** The most characters of a unit name after trimming (`station_units.name`). */
export const STATION_UNIT_NAME_MAX = 50;
/** The most characters of a unit serial number after trimming. */
export const STATION_UNIT_SERIAL_MAX = 64;
/** The most characters of a unit model after trimming (OCPP 1.6 chargePointModel). */
export const STATION_UNIT_MODEL_MAX = 20;

export type StationUnitRow = typeof stationUnits.$inferSelect;

/**
 * A unit as the audit row records it: its id, name, admin metadata (serial
 * number and IP address, null when not set) and EVSE numbers.
 */
export interface UnitSnapshot {
  id: string;
  name: string;
  serialNumber: string | null;
  ipAddress: string | null;
  model: string | null;
  latitude: string | null;
  longitude: string | null;
  evseIds: number[];
}

/** A unit with its EVSEs, ordered by EVSE number. */
export interface StationUnitView {
  id: string;
  stationId: string;
  name: string;
  sortOrder: number;
  /** Admin metadata: never put it in a driver, partner or layout reply. */
  serialNumber: string | null;
  ipAddress: string | null;
  model: string | null;
  /** Where the box stands, both or neither; drivers and partners see it. */
  latitude: string | null;
  longitude: string | null;
  evseIds: string[];
  evseNumbers: number[];
}

export type UnitWriteFailure =
  | 'station_not_found'
  | 'not_found'
  | 'evse_not_found'
  | 'name_in_use'
  | 'limit'
  | 'other_station'
  | 'units_disabled'
  | 'budget_kind_mismatch';

/** The unit fields an update can change. */
export type UnitField = 'name' | 'sortOrder' | 'serialNumber' | 'ipAddress' | 'model' | 'position';

export type UnitWriteResult<T> =
  | {
      ok: true;
      value: T;
      changed: boolean;
      before: UnitSnapshot | null;
      after: UnitSnapshot | null;
      /** The fields an update changed (an update only). */
      fields?: UnitField[];
      /**
       * The units EVSEs left for a new unit (a create only), each as it was
       * before and as it is after the move, so the audit names them too.
       */
      left?: { before: UnitSnapshot; after: UnitSnapshot }[];
    }
  | { ok: false; reason: UnitWriteFailure }
  /** The unit has a load budget, and these EVSEs lack the value it counts them by. */
  | { ok: false; reason: 'rating_missing'; evseNumbers: number[] };

export type StationUnitTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Tx = StationUnitTx;

/** Locks the station row; null when the station does not exist. */
async function lockStation(tx: Tx, stationUuid: string): Promise<{ usesUnits: boolean } | null> {
  const rows = await tx
    .select({ usesUnits: chargingStations.usesUnits })
    .from(chargingStations)
    .where(eq(chargingStations.id, stationUuid))
    .for('update');
  return rows[0] ?? null;
}

export type UsesUnitsResult =
  | { ok: true; changed: boolean; before: boolean; after: boolean }
  | { ok: false; reason: 'station_not_found' | 'units_in_use' | 'feature_off' };

/**
 * Turns the station's Uses Station Units switch on or off, under the station
 * lock the unit writes take, so a unit created at the same time either sees
 * the switch on or the switch stays on. Off is refused while the station has
 * a unit, and on is refused while the system-wide Enable Station Units
 * setting is off (read fresh in the transaction). Runs in `tx` (the station
 * update) or its own transaction.
 */
export async function setStationUsesUnits(
  stationUuid: string,
  on: boolean,
  tx?: StationUnitTx,
): Promise<UsesUnitsResult> {
  const work = async (t: Tx): Promise<UsesUnitsResult> => {
    const station = await lockStation(t, stationUuid);
    if (station == null) return { ok: false, reason: 'station_not_found' };
    if (station.usesUnits === on) {
      return { ok: true, changed: false, before: on, after: on };
    }
    if (on && !(await stationUnitsFeatureOnInTx(t))) return { ok: false, reason: 'feature_off' };
    if (!on) {
      const [row] = await t
        .select({ n: sql<number>`count(*)::int` })
        .from(stationUnits)
        .where(eq(stationUnits.stationId, stationUuid));
      if ((row?.n ?? 0) > 0) return { ok: false, reason: 'units_in_use' };
    }
    await t
      .update(chargingStations)
      .set({ usesUnits: on, updatedAt: new Date() })
      .where(eq(chargingStations.id, stationUuid));
    return { ok: true, changed: true, before: station.usesUnits, after: on };
  };
  return tx == null ? db.transaction(work) : work(tx);
}

async function snapshot(tx: Tx, unit: StationUnitRow): Promise<UnitSnapshot> {
  const rows = await tx
    .select({ evseId: evses.evseId })
    .from(evses)
    .where(eq(evses.unitId, unit.id))
    .orderBy(asc(evses.evseId));
  return {
    id: unit.id,
    name: unit.name,
    serialNumber: unit.serialNumber,
    ipAddress: unit.ipAddress,
    model: unit.model,
    latitude: unit.latitude,
    longitude: unit.longitude,
    evseIds: rows.map((r) => r.evseId),
  };
}

async function nameTaken(
  tx: Tx,
  stationUuid: string,
  name: string,
  exceptUnitId: string | null,
): Promise<boolean> {
  const rows = await tx
    .select({ id: stationUnits.id })
    .from(stationUnits)
    .where(
      and(
        eq(stationUnits.stationId, stationUuid),
        sql`lower(${stationUnits.name}) = lower(${name})`,
        exceptUnitId == null ? undefined : sql`${stationUnits.id} <> ${exceptUnitId}`,
      ),
    );
  return rows.length > 0;
}

async function runUnitWrite<T>(
  work: (tx: Tx) => Promise<UnitWriteResult<T>>,
): Promise<UnitWriteResult<T>> {
  try {
    return await db.transaction(work);
  } catch (err: unknown) {
    // Two creates or renames of one name that raced past the read above.
    if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) return { ok: false, reason: 'name_in_use' };
    throw err;
  }
}

/**
 * The admin metadata of a unit as the service passes it: a checked value, or
 * null to clear it. Left out keeps the stored value (update) or stores none
 * (create).
 */
export interface UnitDetailsInput {
  serialNumber?: string | null;
  ipAddress?: string | null;
  model?: string | null;
  /** Both coordinates, or null for none. */
  position?: { latitude: string; longitude: string } | null;
}

/**
 * Why the EVSE cannot join the unit because of its load budget: the budget is
 * AC or DC, and an EVSE of the other kind, or one that holds both, would break
 * it; and an EVSE without the value the budget counts it by could pass it
 * unseen. A unit without a budget takes anything, one with a budget also an
 * EVSE without a typed connector.
 */
async function budgetRefusal(
  tx: Tx,
  unitId: string,
  evseId: string,
): Promise<Extract<UnitWriteResult<never>, { ok: false }> | null> {
  const [budget] = await tx
    .select({ kind: stationUnitLoadBudgets.kind })
    .from(stationUnitLoadBudgets)
    .where(eq(stationUnitLoadBudgets.unitId, unitId));
  if (budget == null) return null;
  const rows = await tx
    .select({
      connectorType: connectors.connectorType,
      maxPowerKw: connectors.maxPowerKw,
    })
    .from(connectors)
    .where(and(eq(connectors.evseId, evseId), isNull(connectors.retiredAt)));
  const kind = evseChargingKind(rows);
  if (kind != null && kind !== budget.kind) return { ok: false, reason: 'budget_kind_mismatch' };
  const evseNumbers = await evsesWithoutUnitRating(tx, budget.kind === 'dc' ? 'dc' : 'ac', [
    evseId,
  ]);
  return evseNumbers.length > 0 ? { ok: false, reason: 'rating_missing', evseNumbers } : null;
}

/**
 * Creates a unit at the end of the station's order. `evseIds` (EVSE row ids)
 * move into the new unit from wherever they were; each must be an EVSE of
 * the station.
 */
export async function createStationUnit(
  stationUuid: string,
  input: { name: string; evseIds?: string[] } & UnitDetailsInput,
): Promise<UnitWriteResult<StationUnitRow>> {
  const name = input.name.trim();
  return runUnitWrite(async (tx) => {
    const station = await lockStation(tx, stationUuid);
    if (station == null) return { ok: false, reason: 'station_not_found' };
    if (!station.usesUnits) return { ok: false, reason: 'units_disabled' };
    const counts = await tx
      .select({
        n: sql<number>`count(*)::int`,
        maxOrder: sql<number>`coalesce(max(${stationUnits.sortOrder}), -1)::int`,
      })
      .from(stationUnits)
      .where(eq(stationUnits.stationId, stationUuid));
    const n = counts[0]?.n ?? 0;
    if (n >= STATION_UNITS_MAX) return { ok: false, reason: 'limit' };
    if (await nameTaken(tx, stationUuid, name, null)) return { ok: false, reason: 'name_in_use' };
    const evseIds = [...new Set(input.evseIds ?? [])];
    let previousUnits: StationUnitRow[] = [];
    if (evseIds.length > 0) {
      const found = await tx
        .select({ id: evses.id, stationId: evses.stationId, unitId: evses.unitId })
        .from(evses)
        .where(inArray(evses.id, evseIds))
        .for('update');
      if (found.length !== evseIds.length) return { ok: false, reason: 'evse_not_found' };
      if (found.some((e) => e.stationId !== stationUuid)) {
        return { ok: false, reason: 'other_station' };
      }
      const previousIds = [
        ...new Set(found.map((e) => e.unitId).filter((id): id is string => id != null)),
      ];
      if (previousIds.length > 0) {
        previousUnits = await tx
          .select()
          .from(stationUnits)
          .where(inArray(stationUnits.id, previousIds))
          .orderBy(asc(stationUnits.sortOrder), asc(stationUnits.name));
      }
    }
    const leftBefore = await Promise.all(previousUnits.map((u) => snapshot(tx, u)));
    const [unit] = await tx
      .insert(stationUnits)
      .values({
        stationId: stationUuid,
        name,
        sortOrder: (counts[0]?.maxOrder ?? -1) + 1,
        serialNumber: input.serialNumber ?? null,
        ipAddress: input.ipAddress ?? null,
        model: input.model ?? null,
        latitude: input.position?.latitude ?? null,
        longitude: input.position?.longitude ?? null,
        positionUpdatedAt: input.position != null ? new Date() : null,
      })
      .returning();
    if (unit == null) throw new Error('Station unit insert returned no row');
    if (evseIds.length > 0) {
      await tx
        .update(evses)
        .set({ unitId: unit.id, updatedAt: new Date() })
        .where(and(inArray(evses.id, evseIds), eq(evses.stationId, stationUuid)));
    }
    const left = await Promise.all(
      previousUnits.map(async (u, i) => ({
        before: leftBefore[i] as UnitSnapshot,
        after: await snapshot(tx, u),
      })),
    );
    return {
      ok: true,
      value: unit,
      changed: true,
      before: null,
      after: await snapshot(tx, unit),
      left,
    };
  });
}

/** Renames a unit, changes its admin metadata or moves it in the station's order. */
export async function updateStationUnit(
  stationUuid: string,
  unitId: string,
  input: { name?: string; sortOrder?: number } & UnitDetailsInput,
): Promise<UnitWriteResult<StationUnitRow>> {
  return runUnitWrite(async (tx) => {
    if ((await lockStation(tx, stationUuid)) == null)
      return { ok: false, reason: 'station_not_found' };
    const [unit] = await tx
      .select()
      .from(stationUnits)
      .where(and(eq(stationUnits.id, unitId), eq(stationUnits.stationId, stationUuid)));
    if (unit == null) return { ok: false, reason: 'not_found' };
    const name = input.name?.trim();
    const nameChanged = name != null && name !== unit.name;
    const orderChanged = input.sortOrder != null && input.sortOrder !== unit.sortOrder;
    const serialChanged =
      input.serialNumber !== undefined && input.serialNumber !== unit.serialNumber;
    const ipChanged = input.ipAddress !== undefined && input.ipAddress !== unit.ipAddress;
    const modelChanged = input.model !== undefined && input.model !== unit.model;
    const nextLat =
      input.position === undefined ? unit.latitude : (input.position?.latitude ?? null);
    const nextLng =
      input.position === undefined ? unit.longitude : (input.position?.longitude ?? null);
    const positionChanged = nextLat !== unit.latitude || nextLng !== unit.longitude;
    const before = await snapshot(tx, unit);
    if (
      !nameChanged &&
      !orderChanged &&
      !serialChanged &&
      !ipChanged &&
      !modelChanged &&
      !positionChanged
    ) {
      return { ok: true, value: unit, changed: false, before, after: before, fields: [] };
    }
    const fields: UnitField[] = [
      ...(nameChanged ? (['name'] as const) : []),
      ...(orderChanged ? (['sortOrder'] as const) : []),
      ...(serialChanged ? (['serialNumber'] as const) : []),
      ...(ipChanged ? (['ipAddress'] as const) : []),
      ...(modelChanged ? (['model'] as const) : []),
      ...(positionChanged ? (['position'] as const) : []),
    ];
    if (nameChanged && (await nameTaken(tx, stationUuid, name, unit.id))) {
      return { ok: false, reason: 'name_in_use' };
    }
    const [updated] = await tx
      .update(stationUnits)
      .set({
        // Partners see the name only (OCPI physical_reference), so only a
        // rename moves the time their EVSE last_updated reads.
        ...(nameChanged ? { name, nameUpdatedAt: new Date() } : {}),
        ...(orderChanged ? { sortOrder: input.sortOrder } : {}),
        ...(serialChanged ? { serialNumber: input.serialNumber ?? null } : {}),
        ...(ipChanged ? { ipAddress: input.ipAddress ?? null } : {}),
        ...(modelChanged ? { model: input.model ?? null } : {}),
        ...(positionChanged
          ? { latitude: nextLat, longitude: nextLng, positionUpdatedAt: new Date() }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(stationUnits.id, unit.id))
      .returning();
    if (updated == null) throw new Error('Station unit update returned no row');
    return {
      ok: true,
      value: updated,
      changed: true,
      fields,
      before,
      after: {
        ...before,
        name: updated.name,
        serialNumber: updated.serialNumber,
        ipAddress: updated.ipAddress,
        model: updated.model,
        latitude: updated.latitude,
        longitude: updated.longitude,
      },
    };
  });
}

/**
 * Deletes a unit. Its EVSEs leave the unit first in the same transaction (the
 * foreign key refuses a delete while an EVSE still names the unit); its
 * favorites and watches go with it (cascade).
 */
export async function deleteStationUnit(
  stationUuid: string,
  unitId: string,
): Promise<UnitWriteResult<null>> {
  return runUnitWrite(async (tx) => {
    if ((await lockStation(tx, stationUuid)) == null)
      return { ok: false, reason: 'station_not_found' };
    const [unit] = await tx
      .select()
      .from(stationUnits)
      .where(and(eq(stationUnits.id, unitId), eq(stationUnits.stationId, stationUuid)));
    if (unit == null) return { ok: false, reason: 'not_found' };
    const before = await snapshot(tx, unit);
    await tx
      .update(evses)
      .set({ unitId: null, updatedAt: new Date() })
      .where(and(eq(evses.unitId, unit.id), eq(evses.stationId, stationUuid)));
    await tx.delete(stationUnits).where(eq(stationUnits.id, unit.id));
    return { ok: true, value: null, changed: true, before, after: null };
  });
}

/**
 * Moves one EVSE into a unit of its station, or out of every unit (null). An
 * EVSE already in that unit writes nothing (`changed: false`). `before` is the
 * unit the EVSE left and `after` the unit it joined, each as it is after the
 * move, so the audit row names both.
 */
export async function setEvseUnit(
  stationUuid: string,
  evseUuid: string,
  unitId: string | null,
): Promise<UnitWriteResult<null>> {
  return runUnitWrite(async (tx) => {
    const station = await lockStation(tx, stationUuid);
    if (station == null) return { ok: false, reason: 'station_not_found' };
    if (unitId != null && !station.usesUnits) return { ok: false, reason: 'units_disabled' };
    const [evse] = await tx
      .select({ id: evses.id, stationId: evses.stationId, unitId: evses.unitId })
      .from(evses)
      .where(eq(evses.id, evseUuid))
      .for('update');
    if (evse == null || evse.stationId !== stationUuid)
      return { ok: false, reason: 'evse_not_found' };
    let target: StationUnitRow | null = null;
    if (unitId != null) {
      const [unit] = await tx.select().from(stationUnits).where(eq(stationUnits.id, unitId));
      // A unit of another station answers like an unknown one, so a
      // caller learns nothing about units outside its station.
      if (unit == null || unit.stationId !== stationUuid) return { ok: false, reason: 'not_found' };
      const refused = evse.unitId === unitId ? null : await budgetRefusal(tx, unit.id, evse.id);
      if (refused != null) return refused;
      target = unit;
    }
    const previous =
      evse.unitId == null
        ? null
        : ((await tx.select().from(stationUnits).where(eq(stationUnits.id, evse.unitId)))[0] ??
          null);
    if (evse.unitId === unitId) {
      const same = previous == null ? null : await snapshot(tx, previous);
      return { ok: true, value: null, changed: false, before: same, after: same };
    }
    await tx
      .update(evses)
      .set({ unitId, updatedAt: new Date() })
      .where(and(eq(evses.id, evse.id), eq(evses.stationId, stationUuid)));
    return {
      ok: true,
      value: null,
      changed: true,
      before: previous == null ? null : await snapshot(tx, previous),
      after: target == null ? null : await snapshot(tx, target),
    };
  });
}

/** The units of several stations with their EVSEs, keyed by station row id. */
export async function readUnitsOfStations(
  stationUuids: string[],
): Promise<Map<string, StationUnitView[]>> {
  const out = new Map<string, StationUnitView[]>();
  if (stationUuids.length === 0) return out;
  const units = await db
    .select()
    .from(stationUnits)
    .where(inArray(stationUnits.stationId, stationUuids))
    .orderBy(asc(stationUnits.stationId), asc(stationUnits.sortOrder), asc(stationUnits.name));
  if (units.length === 0) return out;
  const members = await db
    .select({ id: evses.id, evseId: evses.evseId, unitId: evses.unitId })
    .from(evses)
    .where(
      inArray(
        evses.unitId,
        units.map((u) => u.id),
      ),
    )
    .orderBy(asc(evses.evseId));
  const byUnit = new Map<string, { id: string; evseId: number }[]>();
  for (const m of members) {
    if (m.unitId == null) continue;
    const list = byUnit.get(m.unitId) ?? [];
    list.push({ id: m.id, evseId: m.evseId });
    byUnit.set(m.unitId, list);
  }
  for (const u of units) {
    const list = out.get(u.stationId) ?? [];
    const evseRows = byUnit.get(u.id) ?? [];
    list.push({
      id: u.id,
      stationId: u.stationId,
      name: u.name,
      sortOrder: u.sortOrder,
      serialNumber: u.serialNumber,
      ipAddress: u.ipAddress,
      model: u.model,
      latitude: u.latitude,
      longitude: u.longitude,
      evseIds: evseRows.map((e) => e.id),
      evseNumbers: evseRows.map((e) => e.evseId),
    });
    out.set(u.stationId, list);
  }
  return out;
}

/** The units of one station with their EVSEs, in the station's order. */
export async function readStationUnits(stationUuid: string): Promise<StationUnitView[]> {
  return (await readUnitsOfStations([stationUuid])).get(stationUuid) ?? [];
}
