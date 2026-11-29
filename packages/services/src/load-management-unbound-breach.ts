// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { HierarchyNode, PhaseLoad } from './load-management-model.js';
import { ALL_PHASES, getCircuitPhases, nodeCapacityKw } from './load-management-phases.js';
import { fixedLoadKw, fixedPhaseLoad, weightedFixedKw } from './load-management-allocation.js';

/** A node the charging stations no limit bounds put over its limit (I1 unavoidable breach). */
export interface UnboundBreachNode {
  nodeId: string;
  nodeName: string;
  nodeType: HierarchyNode['type'];
  /** The stations no limit bounds below the node, sorted. */
  stationDbIds: string[];
}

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
