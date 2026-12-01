// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { type CircuitStationStatus } from './CircuitStationTable';
import { type NodeEnergyAsset } from './load-management-types';

export interface DetailUnmanaged {
  id: number;
  name: string;
  estimatedDrawKw: number;
}

export interface DetailCircuit {
  id: string;
  name: string;
  breakerRatingAmps: number;
  maxContinuousKw: number;
  currentDrawKw: number;
  availableKw: number;
  phaseConnections?: string | null;
  voltageV?: number | null;
  phaseRotation?: string | null;
  unmanagedLoads: DetailUnmanaged[];
  stations: CircuitStationStatus[];
}

/** A node of the load management hierarchy (transformer, panel or circuit tree). */
export interface DetailNode {
  type?: 'panel' | 'circuit' | 'transformer';
  id: string;
  name: string;
  breakerRatingAmps: number;
  voltageV: number;
  phases: number;
  maxContinuousKw: number;
  safetyMarginKw: number;
  oversubscriptionRatio: number;
  currentDrawKw: number;
  availableKw: number;
  utilization: number;
  totalConnectedKw: number;
  phaseConnections?: string | null;
  supplyCreditKw?: number;
  phaseLoad: { L1: number; L2: number; L3: number } | null;
  perPhaseCapacityKw: number | null;
  energyAssets?: NodeEnergyAsset[];
  circuits: DetailCircuit[];
  childPanels: DetailNode[];
  unmanagedLoads: DetailUnmanaged[];
}

export function findNode(nodes: DetailNode[], id: string): DetailNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = findNode(node.childPanels, id);
    if (found != null) return found;
  }
  return null;
}

export function findCircuit(nodes: DetailNode[], id: string): DetailCircuit | null {
  for (const node of nodes) {
    const circuit = node.circuits.find((c) => c.id === id);
    if (circuit != null) return circuit;
    const found = findCircuit(node.childPanels, id);
    if (found != null) return found;
  }
  return null;
}

export function findCircuitPanel(node: DetailNode, circuitId: string): DetailNode | null {
  if (node.circuits.some((c) => c.id === circuitId)) return node;
  for (const child of node.childPanels) {
    const found = findCircuitPanel(child, circuitId);
    if (found != null) return found;
  }
  return null;
}

export function findUnmanaged(nodes: DetailNode[], id: string): DetailUnmanaged | null {
  for (const node of nodes) {
    const direct = node.unmanagedLoads.find((l) => String(l.id) === id);
    if (direct != null) return direct;
    for (const circuit of node.circuits) {
      const onCircuit = circuit.unmanagedLoads.find((l) => String(l.id) === id);
      if (onCircuit != null) return onCircuit;
    }
    const nested = findUnmanaged(node.childPanels, id);
    if (nested != null) return nested;
  }
  return null;
}
