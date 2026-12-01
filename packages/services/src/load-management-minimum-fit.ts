// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { circuitConductorPhases } from '@evtivity/lib/load-allocation';
import {
  EPSILON_KW,
  type EvseSessionInfo,
  type HierarchyNode,
  type StationPowerInfo,
} from './load-management-model.js';
import { unitContinuousKw } from './evse-limits.js';

/** A node whose busiest phase cannot carry a station's minimum. */
export interface PhaseFitProblem {
  nodeId: string;
  nodeName: string;
  nodeType: HierarchyNode['type'] | 'unit';
  /** What one phase of the node carries, kW. */
  perPhaseKw: number;
}

/** What one phase of `node` carries, kW: its continuous capacity over its conductor phases. */
export function nodePerPhaseKw(node: HierarchyNode): number {
  if (node.perPhaseCapacityKw != null) return node.perPhaseCapacityKw;
  return node.maxContinuousKw / nodePhases(node);
}

function nodePhases(node: HierarchyNode): number {
  return node.type === 'circuit'
    ? circuitConductorPhases(node.phaseConnections, node.phases)
    : Math.max(1, node.phases);
}

/** The stored DC minimums of the stations under `node` other than `exceptId`, kW. */
function otherDcMinimumsKw(node: HierarchyNode, exceptId: string): number {
  let sum = 0;
  for (const s of node.stations) {
    if (s.id !== exceptId && s.hasDcEvse === true) sum += Math.max(0, s.configuredMinPowerKw ?? 0);
  }
  for (const child of node.children) sum += otherDcMinimumsKw(child, exceptId);
  return sum;
}

function pathTo(nodes: readonly HierarchyNode[], stationId: string): HierarchyNode[] | null {
  for (const node of nodes) {
    if (node.stations.some((s) => s.id === stationId)) return [node];
    const below = pathTo(node.children, stationId);
    if (below != null) return [node, ...below];
  }
  return null;
}

/**
 * The minimum power a station is held at (owner decision 2026-12-01): it
 * applies to DC EVSEs only, so 0 on a station without one, and on a mixed
 * station 0 while it charges with no DC session (an AC session keeps its 6 A floor).
 */
export function dcMinimumPowerKw(
  storedKw: number,
  hasDcEvse: boolean,
  sessions: readonly Pick<EvseSessionInfo, 'kind'>[],
): number {
  if (!hasDcEvse || !(storedKw > 0)) return 0;
  if (sessions.length > 0 && !sessions.some((s) => s.kind === 'dc')) return 0;
  return storedKw;
}

/**
 * Why a DC minimum power of `kw` cannot be saved for `station` (owner
 * decision 2026-12-01): `no_dc` for a station without a DC EVSE, else the
 * tightest circuit, panel, transformer or DC unit box whose continuous
 * capacity it does not fit, together with the DC minimums of the other
 * stations under that node, a DC charger drawing it evenly over the node's
 * phases; null when it fits. A station on no circuit is checked for its boxes only.
 */
export function dcMinimumSaveProblem(
  roots: readonly HierarchyNode[],
  station: Pick<StationPowerInfo, 'id' | 'hasDcEvse' | 'unitBudgets'>,
  kw: number,
): { kind: 'no_dc' } | ({ kind: 'capacity'; capacityKw: number } & PhaseFitProblem) | null {
  if (station.hasDcEvse !== true) return { kind: 'no_dc' };
  const problems: Array<PhaseFitProblem & { capacityKw: number }> = [];
  const consider = (problem: PhaseFitProblem & { capacityKw: number }): void => {
    problems.push(problem);
  };
  for (const node of pathTo(roots, station.id) ?? []) {
    const perPhaseKw = nodePerPhaseKw(node);
    // Summed with the DC minimums of every other station under the node (review L5).
    const totalKw = kw + otherDcMinimumsKw(node, station.id);
    if (totalKw / nodePhases(node) > perPhaseKw + EPSILON_KW) {
      consider({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        perPhaseKw,
        capacityKw: perPhaseKw * nodePhases(node),
      });
    }
  }
  for (const budget of station.unitBudgets ?? []) {
    const boxKw = budget.kind === 'dc' ? unitContinuousKw(budget) : null;
    if (boxKw != null && kw > boxKw + EPSILON_KW) {
      consider({
        nodeId: budget.unitId,
        nodeName: budget.unitName ?? budget.unitId,
        nodeType: 'unit',
        perPhaseKw: boxKw,
        capacityKw: boxKw,
      });
    }
  }
  const [found] = problems.sort((a, b) => a.capacityKw - b.capacityKw);
  return found == null ? null : { kind: 'capacity', ...found };
}
