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
// Panels and circuits: the writer computes `max_continuous_kw` on every
// create and update from the rating, voltage, conductor phases and the
// Continuous Load (%) in force (set on the row, else the site country
// default, `continuousLoad`), and refuses a percent outside 50 to 100. A site
// country change recomputes the whole tree (`recomputeSiteContinuousCapacity`).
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
// Station circuit assignment (`charging_stations.circuit_id`): the writer
// assigns and unassigns stations (`assignStationCircuit`) and refuses every
// change that breaks a Local Controller delegation: a station that is not a
// member under a delegated panel, or a member outside its controller's
// delegated panel, also by a circuit or panel delete
// (`local-controller-placement.ts`, 409 LOCAL_CONTROLLER_CIRCUIT_INVALID).
//
// Station Unit budgets (`station_unit_load_budgets`): a budget goes on a unit
// of a station of the site whose EVSEs are all AC or all DC, of that kind; an
// AC budget without phases takes the conductor phases of the station circuit.
//
// Seeds insert rows with fixed ids only while the id is free (`ifMissing`: no
// row written and no audit when it exists), and move a row of an earlier plan
// only while it still holds what that plan seeded (`onlyIf`: no audit when no
// row changed).

import { and, eq, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import {
  circuitConductorPhases,
  computeMaxContinuousKw,
  computeTransformerCapacityKw,
  continuousLoad,
  isContinuousLoadPercentAllowed,
  effectiveCircuitVoltageV,
  isCircuitVoltageAllowed,
  ValidationError,
} from '@evtivity/lib';
import type postgres from 'postgres';
import { client, db } from '../config.js';
import {
  panels,
  circuits,
  transformers,
  stationUnitLoadBudgets,
} from '../schema/load-management.js';
import { chargingStations, sites } from '../schema/assets.js';
import { siteAuditLog } from '../schema/audit.js';
import { writeAudit, type AuditActor } from './audit.js';
import {
  assertStationPlacement,
  assertTreeDeleteKeepsDelegation,
} from './local-controller-placement.js';
import type { AuditChange } from './audit.js';

export type PanelRow = typeof panels.$inferSelect;

export type PanelValues = Omit<typeof panels.$inferInsert, 'maxContinuousKw'>;

export type CircuitRow = typeof circuits.$inferSelect;

export type CircuitValues = Omit<typeof circuits.$inferInsert, 'maxContinuousKw'>;

export type PanelChanges = Partial<Omit<PanelValues, 'id' | 'siteId' | 'createdAt'>>;

export type CircuitChanges = Partial<Omit<CircuitValues, 'id' | 'createdAt'>>;

export type TransformerRow = typeof transformers.$inferSelect;

/** A new transformer: the writer computes `maxContinuousKw`. */
export type TransformerValues = Omit<typeof transformers.$inferInsert, 'maxContinuousKw'>;

export type TransformerChanges = Partial<Omit<TransformerValues, 'id' | 'siteId' | 'createdAt'>>;

/**
 * A write that breaks a rule of the load management tree. A ValidationError
 * (400 VALIDATION_ERROR); `field` names the input the caller should fix.
 */
export class LoadTreeValidationError extends ValidationError {
  public readonly field: string;

  constructor(message: string, field: string) {
    super(message, { field });
    this.name = 'LoadTreeValidationError';
    this.field = field;
  }
}

type Row = Record<string, unknown>;

/** Who makes the change, the audit notes when not the default, and the warn logger. */
export interface LoadTreeWriteContext {
  actor: AuditActor;
  actorUserId?: string | null;
  actorDriverId?: string | null;
  actorApiKeyId?: string | null;
  actorLabel?: string | null;
  /** Replaces the default audit notes (`panel created: <name>` and so on). */
  notes?: string;
  logger?: { warn: (obj: unknown, msg?: string) => void };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a != null && b != null && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

/**
 * The keys of `after` whose value differs from `before`, `updatedAt` left out.
 * Shared with the energy asset writer.
 */
export function changedFields(before: Row, after: Row): { before: Row; after: Row } {
  const b: Row = {};
  const a: Row = {};
  for (const key of Object.keys(after)) {
    if (key === 'updatedAt') continue;
    if (!sameValue(before[key], after[key])) {
      b[key] = before[key] ?? null;
      a[key] = after[key] ?? null;
    }
  }
  return { before: b, after: a };
}

/** The site `load_management_changed` audit row; shared with the energy asset writer. */
export async function writeTreeAudit<B, A>(
  siteId: string,
  ctx: LoadTreeWriteContext,
  change: AuditChange<B, A> & { notes: string },
): Promise<void> {
  await writeAudit<unknown, unknown>(
    { table: siteAuditLog, idColumn: 'site_id' },
    {
      entityId: siteId,
      entityIdSnapshot: siteId,
      action: 'load_management_changed',
      actor: ctx.actor,
      actorUserId: ctx.actorUserId ?? null,
      actorDriverId: ctx.actorDriverId ?? null,
      actorApiKeyId: ctx.actorApiKeyId ?? null,
      actorLabel: ctx.actorLabel ?? null,
      before: change.before,
      after: change.after,
      facts: change.facts,
      notes: ctx.notes ?? change.notes,
    },
    db,
    ctx.logger,
  );
}

// The schema defaults of `panels.voltage_v` and `panels.phases`.
const PANEL_DEFAULT_VOLTAGE_V = 240;
const PANEL_DEFAULT_PHASES = 1;

type TreeDb = Pick<typeof db, 'select' | 'update'>;

/** The row as an update leaves it: `row` with every defined value of `set`. */
function withChanges<T extends object>(row: T, set: object): T {
  const merged = { ...row } as Record<string, unknown>;
  for (const [key, value] of Object.entries(set)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as T;
}

/** Refuses a Continuous Load (%) that is not a whole number from 50 to 100. */
export function assertContinuousLoadPercent(percent: number | null | undefined): void {
  if (percent != null && !isContinuousLoadPercentAllowed(percent)) {
    throw new LoadTreeValidationError(
      'Continuous Load (%) must be a whole number from 50 to 100',
      'continuousLoadPercent',
    );
  }
}

/**
 * Refuses a safety margin that leaves nothing of the capacity: every station
 * below the node would be held at 0 kW. A node without a capacity (an unrated
 * transformer) is not checked.
 */
function assertSafetyMargin(
  marginKw: string | null | undefined,
  capacityKw: string | null | undefined,
): void {
  const margin = Number(marginKw ?? 0);
  if (margin <= 0 || capacityKw == null || margin < Number(capacityKw)) return;
  throw new LoadTreeValidationError(
    `The safety margin of ${String(margin)} kW must be below the capacity of ${Number(capacityKw).toFixed(1)} kW: nothing would be left for charging`,
    'safetyMarginKw',
  );
}

/** The country of a site as stored (a code or an English name), null when unset or missing. */
export async function readSiteCountry(
  siteId: string,
  executor: TreeDb = db,
): Promise<string | null> {
  const [row] = await executor
    .select({ country: sites.country })
    .from(sites)
    .where(eq(sites.id, siteId));
  return row?.country ?? null;
}

type PanelCapacityShape = Pick<
  PanelRow,
  'breakerRatingAmps' | 'voltageV' | 'phases' | 'continuousLoadPercent'
>;

type CircuitCapacityShape = Pick<
  CircuitRow,
  'breakerRatingAmps' | 'voltageV' | 'phaseConnections' | 'continuousLoadPercent'
>;

/** The stored capacity of a panel: its breaker at the Continuous Load (%) in force. */
function panelCapacityKw(panel: PanelCapacityShape, country: string | null): string {
  return String(
    computeMaxContinuousKw(
      panel.breakerRatingAmps,
      panel.voltageV,
      panel.phases,
      continuousLoad(panel.continuousLoadPercent, country).percent,
    ),
  );
}

/** The stored capacity of a circuit on `panel`. */
function circuitCapacityKw(
  circuit: CircuitCapacityShape,
  panel: Pick<PanelRow, 'voltageV' | 'phases'>,
  country: string | null,
): string {
  return String(
    computeMaxContinuousKw(
      circuit.breakerRatingAmps,
      effectiveCircuitVoltageV(circuit.voltageV, panel.voltageV, panel.phases),
      circuitConductorPhases(circuit.phaseConnections, panel.phases),
      continuousLoad(circuit.continuousLoadPercent, country).percent,
    ),
  );
}

async function readCircuitPanel(
  panelId: string,
): Promise<{ voltageV: number; phases: number; siteId: string; country: string | null } | null> {
  const [row] = await db
    .select({
      voltageV: panels.voltageV,
      phases: panels.phases,
      siteId: panels.siteId,
      country: sites.country,
    })
    .from(panels)
    .innerJoin(sites, eq(sites.id, panels.siteId))
    .where(eq(panels.id, panelId));
  return row ?? null;
}

/**
 * Whether a site has load management equipment whose capacity follows its
 * country: a panel, a transformer or a unit box budget of one of its stations.
 */
export async function siteHasLoadManagementTree(
  siteId: string,
  executor: TreeDb = db,
): Promise<boolean> {
  const [row] = await executor
    .select({
      // Aliased tables: a single-table select renders its columns unqualified.
      found: sql<boolean>`EXISTS (SELECT 1 FROM panels p WHERE p.site_id = ${siteId})
        OR EXISTS (SELECT 1 FROM transformers t WHERE t.site_id = ${siteId})
        OR EXISTS (SELECT 1 FROM station_unit_load_budgets b
          JOIN charging_stations cs ON cs.id = b.station_id
          WHERE cs.site_id = ${siteId})`,
    })
    .from(sites)
    .where(eq(sites.id, siteId));
  return row?.found === true;
}

/**
 * Recomputes the stored capacity of every panel and circuit of a site after
 * its country changed: a row without its own Continuous Load (%) takes the new
 * country default. Runs on the caller's transaction; writes one audit row with
 * the country, its default and the capacities before and after, and the unit
 * box budgets that follow the default (computed at read). None when the
 * default did not move and no capacity changed.
 */
export async function recomputeSiteContinuousCapacity(
  executor: TreeDb & Pick<typeof db, 'insert'>,
  siteId: string,
  ctx: LoadTreeWriteContext,
  options: { countryBefore?: string | null } = {},
): Promise<{ panelIds: string[]; circuitIds: string[]; unitIds: string[] }> {
  const country = await readSiteCountry(siteId, executor);
  const defaultBefore = continuousLoad(null, options.countryBefore ?? null).percent;
  const defaultAfter = continuousLoad(null, country).percent;
  const sitePanels = await executor.select().from(panels).where(eq(panels.siteId, siteId));
  const before: Row = {};
  const after: Row = {};
  const panelIds: string[] = [];
  const circuitIds: string[] = [];
  for (const panel of sitePanels) {
    const kw = panelCapacityKw(panel, country);
    if (Number(kw) !== Number(panel.maxContinuousKw)) {
      await executor
        .update(panels)
        .set({ maxContinuousKw: kw, updatedAt: new Date() })
        .where(eq(panels.id, panel.id));
      before[panel.id] = panel.maxContinuousKw;
      after[panel.id] = kw;
      panelIds.push(panel.id);
    }
    const panelCircuits = await executor
      .select()
      .from(circuits)
      .where(eq(circuits.panelId, panel.id));
    for (const circuit of panelCircuits) {
      const circuitKw = circuitCapacityKw(circuit, panel, country);
      if (Number(circuitKw) === Number(circuit.maxContinuousKw)) continue;
      await executor
        .update(circuits)
        .set({ maxContinuousKw: circuitKw, updatedAt: new Date() })
        .where(eq(circuits.id, circuit.id));
      before[circuit.id] = circuit.maxContinuousKw;
      after[circuit.id] = circuitKw;
      circuitIds.push(circuit.id);
    }
  }
  const unitIds =
    defaultBefore === defaultAfter
      ? []
      : (
          await executor
            .select({ unitId: stationUnitLoadBudgets.unitId })
            .from(stationUnitLoadBudgets)
            .innerJoin(chargingStations, eq(chargingStations.id, stationUnitLoadBudgets.stationId))
            .where(
              and(
                eq(chargingStations.siteId, siteId),
                isNull(stationUnitLoadBudgets.continuousLoadPercent),
              ),
            )
        ).map((r) => r.unitId);
  if (panelIds.length > 0 || circuitIds.length > 0 || unitIds.length > 0) {
    await writeAudit(
      { table: siteAuditLog, idColumn: 'site_id' },
      {
        entityId: siteId,
        entityIdSnapshot: siteId,
        action: 'load_management_changed',
        actor: ctx.actor,
        actorUserId: ctx.actorUserId ?? null,
        actorDriverId: ctx.actorDriverId ?? null,
        actorApiKeyId: ctx.actorApiKeyId ?? null,
        actorLabel: ctx.actorLabel ?? null,
        before: {
          country: options.countryBefore ?? null,
          continuousLoadDefaultPercent: defaultBefore,
          maxContinuousKw: before,
        },
        after: {
          country,
          continuousLoadDefaultPercent: defaultAfter,
          maxContinuousKw: after,
        },
        facts: { unitBudgetsAtDefault: unitIds },
        notes: ctx.notes ?? 'capacity recomputed for the site country',
      },
      executor,
      ctx.logger,
    );
  }
  return { panelIds, circuitIds, unitIds };
}

/**
 * Inserts a panel of `values.siteId`. Returns the new row, or null when none
 * was written (`ifMissing` and the id exists): then nothing is audited.
 */
export async function createPanel(
  values: PanelValues,
  ctx: LoadTreeWriteContext,
  options: { ifMissing?: boolean } = {},
): Promise<PanelRow | null> {
  assertContinuousLoadPercent(values.continuousLoadPercent);
  if (values.transformerId != null) {
    await assertPanelTransformerLink(
      values.siteId,
      values.transformerId,
      values.parentPanelId ?? null,
    );
  }
  const maxContinuousKw = panelCapacityKw(
    {
      breakerRatingAmps: values.breakerRatingAmps,
      voltageV: values.voltageV ?? PANEL_DEFAULT_VOLTAGE_V,
      phases: values.phases ?? PANEL_DEFAULT_PHASES,
      continuousLoadPercent: values.continuousLoadPercent ?? null,
    },
    await readSiteCountry(values.siteId),
  );
  assertSafetyMargin(values.safetyMarginKw, maxContinuousKw);
  const insert = db.insert(panels).values({ ...values, maxContinuousKw });
  const rows =
    options.ifMissing === true
      ? await insert.onConflictDoNothing({ target: panels.id }).returning()
      : await insert.returning();
  const created = rows[0];
  if (created == null) return null;
  await writeTreeAudit(created.siteId, ctx, {
    before: null,
    after: { panel: created },
    notes: `panel created: ${created.name}`,
  });
  return created;
}

/**
 * Updates a panel of the site. `existing` is the row the caller read (read
 * here when absent); `onlyIf` narrows the update to a row still in a given
 * state. `recomputeCircuits` recomputes the capacity of the panel's circuits
 * (voltage or phases changed); a circuit voltage the panel no longer allows is
 * cleared, so the circuit runs at the panel voltage. `clearSubPanelPhases`
 * clears the phase connections of the sub-panels when the panel is no longer
 * three-phase. Returns the updated row, or null when no row changed (nothing
 * else written, nothing audited).
 */
export async function updatePanel(
  input: {
    siteId: string;
    panelId: string;
    existing?: PanelRow;
    set: PanelChanges;
    onlyIf?: SQL | undefined;
    recomputeCircuits?: boolean;
    clearSubPanelPhases?: boolean;
  },
  ctx: LoadTreeWriteContext,
): Promise<PanelRow | null> {
  const { siteId, panelId } = input;
  let existing = input.existing;
  if (existing == null) {
    [existing] = await db
      .select()
      .from(panels)
      .where(and(eq(panels.id, panelId), eq(panels.siteId, siteId)));
    if (existing == null) return null;
  }

  if ('transformerId' in input.set || 'parentPanelId' in input.set) {
    const transformerId =
      'transformerId' in input.set ? (input.set.transformerId ?? null) : existing.transformerId;
    const parentPanelId =
      'parentPanelId' in input.set ? (input.set.parentPanelId ?? null) : existing.parentPanelId;
    if (transformerId != null) {
      await assertPanelTransformerLink(siteId, transformerId, parentPanelId);
    }
  }

  assertContinuousLoadPercent(input.set.continuousLoadPercent);
  const country = await readSiteCountry(siteId);
  const maxContinuousKw = panelCapacityKw(withChanges(existing, input.set), country);
  // A stored margin that is too large never blocks another change of the panel.
  if (
    input.set.safetyMarginKw != null ||
    Number(maxContinuousKw) < Number(existing.maxContinuousKw)
  ) {
    assertSafetyMargin(input.set.safetyMarginKw ?? existing.safetyMarginKw, maxContinuousKw);
  }
  const rows = await db
    .update(panels)
    .set({ ...input.set, maxContinuousKw, updatedAt: input.set.updatedAt ?? new Date() })
    .where(
      input.onlyIf == null ? eq(panels.id, panelId) : and(eq(panels.id, panelId), input.onlyIf),
    )
    .returning();
  const updated = rows[0];
  if (updated == null) return null;

  if (input.recomputeCircuits === true) {
    const panelCircuits = await db.select().from(circuits).where(eq(circuits.panelId, panelId));
    for (const circuit of panelCircuits) {
      const keepVoltage =
        circuit.voltageV != null &&
        isCircuitVoltageAllowed(circuit.voltageV, updated.voltageV, updated.phases);
      const circuitMaxKw = circuitCapacityKw(
        { ...circuit, voltageV: keepVoltage ? circuit.voltageV : null },
        updated,
        country,
      );
      // A phase rotation names three phases: a circuit left on fewer drops it.
      const dropRotation =
        circuit.phaseRotation != null &&
        circuitConductorPhases(circuit.phaseConnections, updated.phases) < 3;
      await db
        .update(circuits)
        .set({
          maxContinuousKw: circuitMaxKw,
          ...(circuit.voltageV != null && !keepVoltage ? { voltageV: null } : {}),
          ...(dropRotation ? { phaseRotation: null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(circuits.id, circuit.id));
    }
  }

  if (input.clearSubPanelPhases === true && updated.phases !== 3) {
    await db
      .update(panels)
      .set({ phaseConnections: null, updatedAt: new Date() })
      .where(
        and(
          eq(panels.parentPanelId, panelId),
          eq(panels.siteId, siteId),
          isNotNull(panels.phaseConnections),
        ),
      );
  }

  const change = changedFields(existing, updated);
  await writeTreeAudit(siteId, ctx, {
    before: { panelId, ...change.before },
    after: { panelId, ...change.after },
    notes: `panel updated: ${updated.name}`,
  });
  return updated;
}

/**
 * Deletes a panel of the site: unassigns the site's stations from the panel's
 * circuits, then deletes the panel (the database cascades its circuits and
 * unmanaged loads). `panel` is the row the caller read.
 */
export async function deletePanel(
  input: { siteId: string; panel: PanelRow },
  ctx: LoadTreeWriteContext,
): Promise<void> {
  const { siteId, panel } = input;
  // Under the site row lock the delegation save takes: the panels below this
  // one lose their parent, so the check covers the whole subtree.
  const removed = await client.begin(async (tx) => {
    await tx`SELECT id FROM sites WHERE id = ${siteId} FOR UPDATE`;
    const subtree = await tx<{ id: string }[]>`
      WITH RECURSIVE down AS (
        SELECT id FROM panels WHERE id = ${panel.id}
        UNION ALL
        SELECT p.id FROM panels p JOIN down ON p.parent_panel_id = down.id
      ) CYCLE id SET is_cycle USING path
      SELECT DISTINCT id FROM down
    `;
    const subtreeIds = subtree.map((r) => r.id);
    const subtreeCircuits = await tx<{ id: string; panel_id: string }[]>`
      SELECT id, panel_id FROM circuits WHERE panel_id = ANY(${subtreeIds})
    `;
    await assertTreeDeleteKeepsDelegation(
      siteId,
      subtreeCircuits.map((c) => c.id),
      subtreeIds,
      tx,
    );
    const ownCircuitIds = subtreeCircuits.filter((c) => c.panel_id === panel.id).map((c) => c.id);
    const stepDowns = await tx<{ id: string }[]>`
      SELECT id FROM transformers WHERE fed_from_panel_id = ${panel.id}
    `;
    if (ownCircuitIds.length > 0) {
      await tx`
        UPDATE charging_stations SET circuit_id = NULL, updated_at = now()
        WHERE circuit_id = ANY(${ownCircuitIds}) AND site_id = ${siteId}
      `;
    }
    await tx`DELETE FROM panels WHERE id = ${panel.id}`;
    return { circuitIds: ownCircuitIds, stepDownIds: stepDowns.map((t) => t.id) };
  });

  await writeTreeAudit(siteId, ctx, {
    before: {
      panel,
      circuitIds: removed.circuitIds,
      stepDownTransformerIds: removed.stepDownIds,
    },
    after: null,
    notes: `panel deleted: ${panel.name}`,
  });
}

/**
 * Inserts a circuit on a panel of the site. Returns the new row, or null when
 * none was written (`ifMissing` and the id exists): then nothing is audited.
 */
export async function createCircuit(
  siteId: string,
  values: CircuitValues,
  ctx: LoadTreeWriteContext,
  options: { ifMissing?: boolean } = {},
): Promise<CircuitRow | null> {
  assertContinuousLoadPercent(values.continuousLoadPercent);
  const panel = await readCircuitPanel(values.panelId);
  if (panel == null || panel.siteId !== siteId) {
    throw new LoadTreeValidationError('Panel not found in this site', 'panelId');
  }
  const maxContinuousKw = circuitCapacityKw(
    {
      breakerRatingAmps: values.breakerRatingAmps,
      voltageV: values.voltageV ?? null,
      phaseConnections: values.phaseConnections ?? null,
      continuousLoadPercent: values.continuousLoadPercent ?? null,
    },
    panel,
    panel.country,
  );
  const insert = db.insert(circuits).values({ ...values, maxContinuousKw });
  const rows =
    options.ifMissing === true
      ? await insert.onConflictDoNothing({ target: circuits.id }).returning()
      : await insert.returning();
  const created = rows[0];
  if (created == null) return null;
  await writeTreeAudit(siteId, ctx, {
    before: null,
    after: { circuit: created },
    notes: `circuit created: ${created.name}`,
  });
  return created;
}

/**
 * Updates a circuit on a panel of the site. `existing` is the row the caller
 * read (read here when absent); `onlyIf` narrows the update to a row still in
 * a given state. Returns the updated row, or null when no row changed
 * (nothing audited).
 */
export async function updateCircuit(
  input: {
    siteId: string;
    circuitId: string;
    existing?: CircuitRow;
    set: CircuitChanges;
    onlyIf?: SQL | undefined;
  },
  ctx: LoadTreeWriteContext,
): Promise<CircuitRow | null> {
  const { siteId, circuitId } = input;
  let existing = input.existing;
  if (existing == null) {
    [existing] = await db.select().from(circuits).where(eq(circuits.id, circuitId));
    if (existing == null) return null;
  }

  assertContinuousLoadPercent(input.set.continuousLoadPercent);
  const merged = withChanges(existing, input.set);
  const panel = await readCircuitPanel(merged.panelId);
  if (panel == null || panel.siteId !== siteId) {
    throw new LoadTreeValidationError('Panel not found in this site', 'panelId');
  }
  const maxContinuousKw = circuitCapacityKw(merged, panel, panel.country);
  const rows = await db
    .update(circuits)
    .set({ ...input.set, maxContinuousKw, updatedAt: input.set.updatedAt ?? new Date() })
    .where(
      input.onlyIf == null
        ? eq(circuits.id, circuitId)
        : and(eq(circuits.id, circuitId), input.onlyIf),
    )
    .returning();
  const updated = rows[0];
  if (updated == null) return null;

  const change = changedFields(existing, updated);
  await writeTreeAudit(siteId, ctx, {
    before: { circuitId, ...change.before },
    after: { circuitId, ...change.after },
    notes: `circuit updated: ${updated.name}`,
  });
  return updated;
}

/**
 * Deletes a circuit of the site: unassigns the site's stations from it, then
 * deletes it (the database cascades its unmanaged loads). `circuit` is the row
 * the caller read; it is stored as the audit `before`.
 */
export async function deleteCircuit(
  input: { siteId: string; circuit: { id: string; name: string } & Row },
  ctx: LoadTreeWriteContext,
): Promise<void> {
  const { siteId, circuit } = input;
  // Under the site row lock the delegation save takes.
  await client.begin(async (tx) => {
    await tx`SELECT id FROM sites WHERE id = ${siteId} FOR UPDATE`;
    await assertTreeDeleteKeepsDelegation(siteId, [circuit.id], [], tx);
    await tx`
      UPDATE charging_stations SET circuit_id = NULL, updated_at = now()
      WHERE circuit_id = ${circuit.id} AND site_id = ${siteId}
    `;
    await tx`DELETE FROM circuits WHERE id = ${circuit.id}`;
  });

  await writeTreeAudit(siteId, ctx, {
    before: { circuit },
    after: null,
    notes: `circuit deleted: ${circuit.name}`,
  });
}

type TransformerShape = Pick<TransformerRow, 'kind' | 'ratedKva' | 'fedFromPanelId'>;

/**
 * Why `transformer` cannot feed a panel whose parent is `parentPanelId`, or
 * null when it can.
 */
function panelLinkProblem(
  transformer: TransformerShape,
  parentPanelId: string | null,
): string | null {
  if (transformer.ratedKva == null) return 'An unrated transformer cannot feed a panel';
  if (transformer.kind === 'service') {
    return parentPanelId == null
      ? null
      : 'A service transformer feeds only a top-level panel; a sub-panel takes a step-down transformer';
  }
  return transformer.fedFromPanelId != null && transformer.fedFromPanelId === parentPanelId
    ? null
    : 'A step-down transformer feeds only a sub-panel of the panel it is fed from';
}

/** Refuses a panel link to a transformer that is not of the site or breaks a tree rule. */
async function assertPanelTransformerLink(
  siteId: string,
  transformerId: string,
  parentPanelId: string | null,
): Promise<void> {
  const [transformer] = await db
    .select()
    .from(transformers)
    .where(and(eq(transformers.id, transformerId), eq(transformers.siteId, siteId)));
  if (transformer == null) {
    throw new LoadTreeValidationError('Transformer not found on this site', 'transformerId');
  }
  const problem = panelLinkProblem(transformer, parentPanelId);
  if (problem != null) throw new LoadTreeValidationError(problem, 'transformerId');
}

/**
 * Refuses a transformer shape the CHECK `transformers_kind_feed_check` would
 * refuse, and a feeding panel that is not of the site.
 */
async function assertTransformerFeed(
  siteId: string,
  kind: TransformerRow['kind'],
  fedFromPanelId: string | null,
  checkPanel: boolean,
): Promise<void> {
  if (kind === 'service') {
    if (fedFromPanelId != null) {
      throw new LoadTreeValidationError(
        'A service transformer is fed by the utility, not from a panel',
        'fedFromPanelId',
      );
    }
    return;
  }
  if (fedFromPanelId == null) {
    throw new LoadTreeValidationError(
      'A step-down transformer needs the panel that feeds it',
      'fedFromPanelId',
    );
  }
  if (!checkPanel) return;
  const [panel] = await db
    .select({ id: panels.id, parentPanelId: panels.parentPanelId })
    .from(panels)
    .where(and(eq(panels.id, fedFromPanelId), eq(panels.siteId, siteId)));
  if (panel == null) {
    throw new LoadTreeValidationError('Feeding panel not found on this site', 'fedFromPanelId');
  }
}

function transformerCapacity(values: {
  ratedKva?: string | null | undefined;
  powerFactor?: string | undefined;
  loadingLimitPercent?: number | undefined;
}): string | null {
  const kw = computeTransformerCapacityKw(
    values.ratedKva == null ? null : Number(values.ratedKva),
    values.powerFactor == null ? 0.95 : Number(values.powerFactor),
    values.loadingLimitPercent ?? 100,
  );
  return kw == null ? null : String(kw);
}

/**
 * Inserts a transformer of `values.siteId` with its computed capacity.
 * Returns the new row, or null when none was written (`ifMissing` and the id
 * exists): then nothing is audited.
 */
export async function createTransformer(
  values: TransformerValues,
  ctx: LoadTreeWriteContext,
  options: { ifMissing?: boolean } = {},
): Promise<TransformerRow | null> {
  await assertTransformerFeed(values.siteId, values.kind, values.fedFromPanelId ?? null, true);
  const maxContinuousKw = transformerCapacity(values);
  assertSafetyMargin(values.safetyMarginKw, maxContinuousKw);
  const insert = db.insert(transformers).values({ ...values, maxContinuousKw });
  const rows =
    options.ifMissing === true
      ? await insert.onConflictDoNothing({ target: transformers.id }).returning()
      : await insert.returning();
  const created = rows[0];
  if (created == null) return null;
  await writeTreeAudit(created.siteId, ctx, {
    before: null,
    after: { transformer: created },
    notes: `transformer created: ${created.name}`,
  });
  return created;
}

/**
 * Updates a transformer of the site and recomputes its capacity. `existing`
 * is the row the caller read (read here when absent); `onlyIf` narrows the
 * update to a row still in a given state. A change of kind, feeding panel or
 * rating is refused while a panel it feeds would break a tree rule. Returns
 * the updated row, or null when no row changed (nothing audited).
 */
export async function updateTransformer(
  input: {
    siteId: string;
    transformerId: string;
    existing?: TransformerRow;
    set: TransformerChanges;
    onlyIf?: SQL | undefined;
  },
  ctx: LoadTreeWriteContext,
): Promise<TransformerRow | null> {
  const { siteId, transformerId } = input;
  let existing = input.existing;
  if (existing == null) {
    [existing] = await db
      .select()
      .from(transformers)
      .where(and(eq(transformers.id, transformerId), eq(transformers.siteId, siteId)));
    if (existing == null) return null;
  }

  const merged = { ...existing, ...input.set };
  const kindChanged = merged.kind !== existing.kind;
  const feedChanged = (merged.fedFromPanelId ?? null) !== existing.fedFromPanelId;
  const ratingCleared = merged.ratedKva == null && existing.ratedKva != null;
  if (kindChanged || feedChanged) {
    await assertTransformerFeed(siteId, merged.kind, merged.fedFromPanelId ?? null, feedChanged);
  }
  if (kindChanged || feedChanged || ratingCleared) {
    const linked = await db
      .select({ id: panels.id, parentPanelId: panels.parentPanelId })
      .from(panels)
      .where(and(eq(panels.transformerId, transformerId), eq(panels.siteId, siteId)));
    for (const panel of linked) {
      const problem = panelLinkProblem(
        {
          kind: merged.kind,
          ratedKva: merged.ratedKva ?? null,
          fedFromPanelId: merged.fedFromPanelId ?? null,
        },
        panel.parentPanelId,
      );
      if (problem != null) {
        throw new LoadTreeValidationError(
          `${problem} (it feeds panel ${panel.id})`,
          ratingCleared ? 'ratedKva' : kindChanged ? 'kind' : 'fedFromPanelId',
        );
      }
    }
  }

  const maxContinuousKw = transformerCapacity(merged);
  if (
    input.set.safetyMarginKw != null ||
    Number(maxContinuousKw) < Number(existing.maxContinuousKw ?? Infinity)
  ) {
    assertSafetyMargin(merged.safetyMarginKw, maxContinuousKw);
  }
  const rows = await db
    .update(transformers)
    .set({
      ...input.set,
      maxContinuousKw,
      updatedAt: input.set.updatedAt ?? new Date(),
    })
    .where(
      input.onlyIf == null
        ? eq(transformers.id, transformerId)
        : and(eq(transformers.id, transformerId), input.onlyIf),
    )
    .returning();
  const updated = rows[0];
  if (updated == null) return null;

  const change = changedFields(existing, updated);
  await writeTreeAudit(siteId, ctx, {
    before: { transformerId, ...change.before },
    after: { transformerId, ...change.after },
    notes: `transformer updated: ${updated.name}`,
  });
  return updated;
}

/**
 * Deletes a transformer of the site: unlinks the panels it feeds, then deletes
 * it (an energy asset connected to it loses its connection point, foreign key
 * set null). `transformer` is the row the caller read.
 */
export async function deleteTransformer(
  input: { siteId: string; transformer: TransformerRow },
  ctx: LoadTreeWriteContext,
): Promise<void> {
  const { siteId, transformer } = input;
  const unlinked = await db
    .update(panels)
    .set({ transformerId: null, updatedAt: new Date() })
    .where(and(eq(panels.transformerId, transformer.id), eq(panels.siteId, siteId)))
    .returning({ id: panels.id });

  await db.delete(transformers).where(eq(transformers.id, transformer.id));

  await writeTreeAudit(siteId, ctx, {
    before: { transformer, panelIds: unlinked.map((p) => p.id) },
    after: null,
    notes: `transformer deleted: ${transformer.name}`,
  });
}

/** The shared postgres.js client or a transaction of it. */
type RawSql = postgres.Sql | postgres.TransactionSql;

/**
 * Assigns a station of the site to a circuit, or unassigns it (`circuitId`
 * null). Under the site row lock the delegation save takes, it refuses a
 * station that is not a member under a panel delegated to a Local Controller,
 * and a member outside its controller's delegated panel (409
 * LOCAL_CONTROLLER_CIRCUIT_INVALID). Returns the circuit before and after, or
 * null when the station is not at the site. The caller writes the station
 * audit row.
 */
export async function assignStationCircuit(input: {
  siteId: string;
  stationDbId: string;
  circuitId: string | null;
}): Promise<{
  id: string;
  stationId: string;
  before: string | null;
  after: string | null;
} | null> {
  const { siteId, stationDbId, circuitId } = input;
  return client.begin(async (tx) => {
    await tx`SELECT id FROM sites WHERE id = ${siteId} FOR UPDATE`;
    const [current] = await tx<{ circuit_id: string | null }[]>`
      SELECT circuit_id FROM charging_stations
      WHERE id = ${stationDbId} AND site_id = ${siteId}
      FOR UPDATE
    `;
    if (current == null) return null;
    await assertStationPlacement(tx, stationDbId, circuitId);
    const [row] = await tx<{ id: string; station_id: string; circuit_id: string | null }[]>`
      UPDATE charging_stations SET circuit_id = ${circuitId}, updated_at = now()
      WHERE id = ${stationDbId} AND site_id = ${siteId}
      RETURNING id, station_id, circuit_id
    `;
    if (row == null) return null;
    return {
      id: row.id,
      stationId: row.station_id,
      before: current.circuit_id,
      after: row.circuit_id,
    };
  });
}

/**
 * Delegates one panel subtree to a Local Controller, or ends its delegation (`panelId` null):
 * at most one panel per controller. The caller (local-controller.service.ts) checks the rules
 * under the site row lock in the same transaction and writes the audit row.
 */
export async function setPanelLocalController(
  tx: RawSql,
  localControllerId: string,
  panelId: string | null,
): Promise<void> {
  await tx`
    UPDATE panels SET local_controller_id = NULL, updated_at = now()
    WHERE local_controller_id = ${localControllerId}
      AND (${panelId}::text IS NULL OR id <> ${panelId}::text)
  `;
  if (panelId != null) {
    await tx`
      UPDATE panels SET local_controller_id = ${localControllerId}, updated_at = now()
      WHERE id = ${panelId}
    `;
  }
}
