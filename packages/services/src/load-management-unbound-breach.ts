// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { HierarchyNode, PhaseLoad, StationPowerInfo } from './load-management-model.js';
import { boxMayPassBudget } from './load-management-unit-boxes.js';
import { ALL_PHASES, getCircuitPhases, nodeCapacityKw } from './load-management-phases.js';
import { fixedLoadKw, fixedPhaseLoad, weightedFixedKw } from './load-management-allocation.js';

/**
 * A node the charging stations no limit bounds put over its limit (I1
 * unavoidable breach): a circuit, panel or transformer, or a Station Unit box
 * (`unit`, its id the unit's).
 */
export interface UnboundBreachNode {
  nodeId: string;
  nodeName: string;
  nodeType: HierarchyNode['type'] | 'unit';
  /** The stations no limit bounds below the node (one for a unit box), sorted. */
  stationDbIds: string[];
  /** Why each of them is unbound, by station id (the operator alert names it). */
  reasons?: Record<string, UnboundBreachReason>;
}

/**
 * Why load management cannot bound a station: it counts with no bound (a
 * refusal, a cut it never answered, no limit known), or it holds a charging
 * profile set outside load management.
 */
export type UnboundBreachReason = 'no_answer' | 'foreign_profile';

const BREACH_TOLERANCE_KW = 1e-3;

function threePhaseCircuit(node: HierarchyNode): boolean {
  return node.phaseConnections != null
    ? getCircuitPhases(node.phaseConnections).length === 3
    : node.phases === 3;
}

function overPhase(node: HierarchyNode, held: ReadonlyMap<string, number>): boolean {
  const load: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
  if (node.type === 'circuit') {
    if (!threePhaseCircuit(node)) return false;
    fixedPhaseLoad(
      {
        ...node,
        type: 'panel',
        children: [node],
        unmanagedLoadKw: 0,
        supplyLoadKw: 0,
        supplySinglePhaseLoadKw: 0,
      },
      held,
      load,
    );
    return ALL_PHASES.some((p) => load[p] > node.maxContinuousKw / 3 + BREACH_TOLERANCE_KW);
  }
  if (node.phases !== 3 || node.perPhaseCapacityKw == null) return false;
  const perPhase = node.perPhaseCapacityKw;
  fixedPhaseLoad(node, held, load);
  return ALL_PHASES.some(
    (p) =>
      load[p] >
      perPhase -
        node.safetyMarginKw / 3 +
        (node.supplyPhaseCreditKw?.[p] ?? 0) +
        BREACH_TOLERANCE_KW,
  );
}

function stationsBelow(node: HierarchyNode, ids: ReadonlySet<string>, into: string[]): void {
  for (const s of node.stations) if (ids.has(s.id)) into.push(s.id);
  for (const child of node.children) stationsBelow(child, ids, into);
}

/**
 * The nodes whose fixed loads and the reservations of the charging stations no
 * limit bounds (`unboundIds`, reserved at `reservedKw`) alone exceed their
 * limit, as the allocation measures it: no other station's cut or stop can
 * bring them back (I1 unavoidable breach).
 */
export function unboundBreaches(
  roots: readonly HierarchyNode[],
  reservedKw: ReadonlyMap<string, number>,
  unboundIds: ReadonlySet<string>,
): UnboundBreachNode[] {
  const held = new Map([...reservedKw].filter(([id]) => unboundIds.has(id)));
  const found: UnboundBreachNode[] = [];
  if (held.size === 0) return found;
  const visit = (node: HierarchyNode): void => {
    for (const child of node.children) visit(child);
    const stationDbIds: string[] = [];
    stationsBelow(node, unboundIds, stationDbIds);
    if (stationDbIds.length === 0) return;
    const over =
      node.type === 'circuit'
        ? fixedLoadKw(node, held) > node.maxContinuousKw + BREACH_TOLERANCE_KW
        : weightedFixedKw(node, held) > nodeCapacityKw(node) + BREACH_TOLERANCE_KW;
    if (over || overPhase(node, held)) {
      found.push({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        stationDbIds: stationDbIds.sort(),
      });
    }
  };
  for (const root of roots) visit(root);
  return found.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
}

/**
 * The EVSEs of a station on EVSE defaults with only some defaults unbound: the
 * unbound EVSE numbers, and what each bounded default might enforce in box terms.
 */
export interface PartlyUnboundEvses {
  unbound: ReadonlySet<number>;
  bounded: ReadonlyMap<number, { a: number; kw: number }>;
}

/**
 * The unit boxes of the stations no limit bounds (`unboundIds`) whose EVSE
 * ratings together pass the box's continuous limit (`boxMayPassBudget`): no
 * limit of load management bounds what such a box carries, so it is recorded
 * and alerted like a node (I1 unavoidable breach, owner decision 2026-11-30).
 */
export function unitBoxBreaches(
  stations: readonly StationPowerInfo[],
  unboundIds: ReadonlySet<string>,
  partlyUnbound: ReadonlyMap<string, PartlyUnboundEvses> = new Map(),
): UnboundBreachNode[] {
  const found: UnboundBreachNode[] = [];
  for (const station of stations) {
    const partly = unboundIds.has(station.id) ? null : partlyUnbound.get(station.id);
    if (!unboundIds.has(station.id) && partly == null) continue;
    for (const budget of station.unitBudgets ?? []) {
      const inBox = (station.unitEvses ?? []).filter((e) => e.unitId === budget.unitId);
      // Partly unbound (review L1): the unbound EVSEs at their ratings, the others at
      // what their defaults might enforce; a box with no unbound EVSE is bounded.
      const evses =
        partly == null
          ? inBox
          : inBox.some((e) => partly.unbound.has(e.evseNumber))
            ? inBox.map((e) => {
                if (partly.unbound.has(e.evseNumber)) return e;
                const bounded = partly.bounded.get(e.evseNumber);
                return bounded == null ? e : { ...e, ratingA: bounded.a, ratingKw: bounded.kw };
              })
            : [];
      if (!boxMayPassBudget(budget, evses)) continue;
      found.push({
        nodeId: budget.unitId,
        nodeName: budget.unitName ?? budget.unitId,
        nodeType: 'unit',
        stationDbIds: [station.id],
      });
    }
  }
  return found.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
}
