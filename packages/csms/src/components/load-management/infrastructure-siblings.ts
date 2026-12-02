// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { type CircuitStationStatus } from './CircuitStationTable';
import { findCircuitPanel, findStationPath, type DetailNode } from './infrastructure-detail-tree';
import {
  isTransformerNode,
  type InfrastructureSelection,
  type TransformerItem,
} from './load-management-types';

/** The list of nodes (top level or a node's children) that holds the node with this id. */
function parentList(nodes: DetailNode[], id: string): DetailNode[] | null {
  if (nodes.some((n) => n.id === id)) return nodes;
  for (const node of nodes) {
    const found = parentList(node.childPanels, id);
    if (found != null) return found;
  }
  return null;
}

function treeTransformerIds(nodes: DetailNode[], ids = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (isTransformerNode(node)) ids.add(node.id);
    treeTransformerIds(node.childPanels, ids);
  }
  return ids;
}

function stationIdsOnCircuits(nodes: DetailNode[], ids = new Set<string>()): Set<string> {
  for (const node of nodes) {
    for (const circuit of node.circuits) for (const s of circuit.stations) ids.add(s.id);
    stationIdsOnCircuits(node.childPanels, ids);
  }
  return ids;
}

/**
 * The items of the same kind under the same parent as the selected item, in
 * the order the Electrical Infrastructure tree shows them, the selected item
 * included. A station's siblings are the stations on every circuit of its
 * panel. A transformer outside the tree has the other unlinked transformers as
 * siblings, a station on no circuit the other stations on no circuit. A unit's siblings are the units of its station (`unitIds`, in the
 * order of the station's unit list).
 */
export function infrastructureSiblings(
  selection: InfrastructureSelection,
  hierarchy: DetailNode[],
  stations: CircuitStationStatus[],
  transformers: TransformerItem[],
  unitIds: readonly string[] = [],
): InfrastructureSelection[] {
  switch (selection.kind) {
    case 'transformer': {
      const list = parentList(hierarchy, selection.id);
      if (list != null) {
        return list
          .filter((n) => isTransformerNode(n))
          .map((n) => ({ kind: 'transformer', id: n.id }));
      }
      const inTree = treeTransformerIds(hierarchy);
      return transformers
        .filter((tx) => !inTree.has(tx.id))
        .map((tx) => ({ kind: 'transformer', id: tx.id }));
    }
    case 'panel': {
      const list = parentList(hierarchy, selection.id) ?? [];
      return list.filter((n) => !isTransformerNode(n)).map((n) => ({ kind: 'panel', id: n.id }));
    }
    case 'circuit': {
      for (const root of hierarchy) {
        const panel = findCircuitPanel(root, selection.id);
        if (panel != null) return panel.circuits.map((c) => ({ kind: 'circuit', id: c.id }));
      }
      return [];
    }
    case 'station': {
      // Every station on the circuits of the station's panel, so a station alone
      // on its circuit still steps to the stations of the sibling circuits.
      const path = findStationPath(hierarchy, selection.id);
      const panel = path?.ancestors[0];
      if (panel != null) {
        return panel.circuits.flatMap((c) =>
          c.stations.map((s) => ({ kind: 'station' as const, id: s.id })),
        );
      }
      const onCircuit = stationIdsOnCircuits(hierarchy);
      return stations
        .filter((s) => !onCircuit.has(s.id))
        .map((s) => ({ kind: 'station', id: s.id }));
    }
    case 'unit': {
      const stationId = selection.stationId;
      if (stationId == null) return [];
      return unitIds.map((id) => ({ kind: 'unit', id, stationId }));
    }
    default:
      return [];
  }
}
