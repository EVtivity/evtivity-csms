// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import type { db } from '@evtivity/database';
import { connectors, evses, stationUnitLoadBudgets } from '@evtivity/database';
import { hasNoRating } from '@evtivity/lib/connector-power';
import { unitEvsesOf } from '@evtivity/services/load-management-site-status';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

interface ConnectorRating {
  connectorId: number;
  connectorType: string | null;
  maxPowerKw: string | null;
  maxCurrentAmps: number | null;
}

/** The new values of a connector: left out keeps the stored one, null clears it. */
export interface ConnectorRatingChange {
  connectorId: number;
  connectorType?: string | undefined;
  maxPowerKw?: number | null | undefined;
  maxCurrentAmps?: number | null | undefined;
}

export interface ClearedRating {
  connectorId: number;
  field: 'maxPowerKw' | 'maxCurrentAmps';
}

/** The connectors as the change leaves them. */
function storedAfter(
  stored: readonly ConnectorRating[],
  changes: readonly ConnectorRatingChange[],
): ConnectorRating[] {
  return stored.map((c) => {
    const change = changes.find((x) => x.connectorId === c.connectorId);
    if (change == null) return c;
    const { connectorType = c.connectorType, maxPowerKw, maxCurrentAmps } = change;
    return {
      ...c,
      connectorType,
      maxPowerKw:
        maxPowerKw === undefined ? c.maxPowerKw : maxPowerKw === null ? null : String(maxPowerKw),
      maxCurrentAmps: maxCurrentAmps === undefined ? c.maxCurrentAmps : maxCurrentAmps,
    };
  });
}

/**
 * The first connector the change edits and leaves with neither a maximum power nor a maximum
 * current. A connector whose values stay as they are is not edited, so one that never had a rating
 * stops no other change.
 */
export function editedWithoutRating(
  stored: readonly ConnectorRating[],
  changes: readonly ConnectorRatingChange[],
): number | null {
  const without = storedAfter(stored, changes).find((after, i) => {
    const before = stored[i];
    const edited =
      after.connectorType !== before?.connectorType ||
      Number(after.maxPowerKw ?? 0) !== Number(before.maxPowerKw ?? 0) ||
      after.maxCurrentAmps !== before.maxCurrentAmps;
    return edited && hasNoRating(after);
  });
  return without?.connectorId ?? null;
}

/**
 * The first cleared rating that would let the unit of the EVSE pass its load budget unseen: load
 * management holds a box to its budget only while the ratings of its EVSEs together pass it, so an
 * EVSE must keep a rating, and clearing must not make it count less current. Null when the change
 * clears nothing, or nothing that counts.
 */
export function clearedBudgetRating(
  budgetKind: string,
  stored: readonly ConnectorRating[],
  changes: readonly ConnectorRatingChange[],
): ClearedRating | null {
  const cleared = changes.flatMap((change): ClearedRating[] => {
    const before = stored.find((c) => c.connectorId === change.connectorId);
    return (['maxCurrentAmps', 'maxPowerKw'] as const)
      .filter((field) => change[field] === null && before?.[field] != null)
      .map((field) => ({ connectorId: change.connectorId, field }));
  });
  const [first] = cleared;
  if (first == null) return null;

  const after = storedAfter(stored, changes);
  if (after.every(hasNoRating)) return first;
  if (budgetKind !== 'ac') return null;
  return countedAmps(after) < countedAmps(stored) ? first : null;
}

/** The current load management counts an EVSE with these connectors at. */
function countedAmps(rows: readonly ConnectorRating[]): number {
  const evse = { stationId: 'station', evseDbId: 'evse', evseNumber: 1, unitId: 'unit' };
  return unitEvsesOf(rows.map((c) => ({ ...evse, ...c }))).get('station')?.[0]?.ratingA ?? 0;
}

export interface RatingRefusal {
  code: 'CONNECTOR_RATING_REQUIRED' | 'UNIT_BUDGET_NEEDS_CONNECTOR_RATING';
  details: ClearedRating;
}

/**
 * Why the change of the connectors of an EVSE is refused (`editedWithoutRating`,
 * `clearedBudgetRating`), read with the EVSE locked until the transaction ends: of two changes at
 * once the second one sees what the first one left, and a unit budget waits for both.
 */
export async function findRatingRefusal(
  tx: Tx,
  evseDbId: string,
  changes: readonly ConnectorRatingChange[],
): Promise<RatingRefusal | null> {
  if (changes.length === 0) return null;
  const [evse] = await tx
    .select({ unitId: evses.unitId })
    .from(evses)
    .where(eq(evses.id, evseDbId))
    .for('no key update');
  const stored = await tx
    .select({
      connectorId: connectors.connectorId,
      connectorType: connectors.connectorType,
      maxPowerKw: connectors.maxPowerKw,
      maxCurrentAmps: connectors.maxCurrentAmps,
    })
    .from(connectors)
    .where(eq(connectors.evseId, evseDbId))
    .orderBy(connectors.connectorId);
  const connectorId = editedWithoutRating(stored, changes);
  if (connectorId != null) {
    return { code: 'CONNECTOR_RATING_REQUIRED', details: { connectorId, field: 'maxPowerKw' } };
  }
  if (evse?.unitId == null) return null;
  const [budget] = await tx
    .select({ kind: stationUnitLoadBudgets.kind })
    .from(stationUnitLoadBudgets)
    .where(eq(stationUnitLoadBudgets.unitId, evse.unitId));
  if (budget == null) return null;
  const cleared = clearedBudgetRating(budget.kind, stored, changes);
  return cleared == null ? null : { code: 'UNIT_BUDGET_NEEDS_CONNECTOR_RATING', details: cleared };
}
