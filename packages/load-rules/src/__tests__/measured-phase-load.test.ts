// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The phase bars of the load management page: a car counts on the phases it charges on.

import { describe, expect, it } from 'vitest';
import type { EvseSessionInfo, HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import { measuredPhaseLoad } from '../load-management-rules.js';

const session = (drawKw: number | null, over: Partial<EvseSessionInfo> = {}): EvseSessionInfo =>
  ({ sessionId: 's', kind: 'ac', phases: null, drawKw, ...over }) as EvseSessionInfo;

const station = (
  currentDrawKw: number,
  sessions: EvseSessionInfo[],
  over: Partial<StationPowerInfo> = {},
): StationPowerInfo =>
  ({ id: 'sta', currentDrawKw, sessions, circuitPhases: 3, ...over }) as StationPowerInfo;

const node = (over: Partial<HierarchyNode>): HierarchyNode =>
  ({
    type: 'panel',
    id: 'n',
    name: 'n',
    maxContinuousKw: 26.6,
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    stations: [],
    children: [],
    phases: 3,
    voltageV: 230,
    phaseConnections: null,
    ...over,
  }) as HierarchyNode;

const circuit = (stations: StationPowerInfo[], over: Partial<HierarchyNode> = {}): HierarchyNode =>
  node({
    type: 'circuit',
    id: 'c',
    stations,
    currentDrawKw: stations.reduce((sum, s) => sum + s.currentDrawKw, over.unmanagedLoadKw ?? 0),
    ...over,
  });

describe('measuredPhaseLoad', () => {
  it('counts a single-phase car on its phase in full', () => {
    const panel = node({ children: [circuit([station(6.5, [session(6.5, { phases: 'L1' })])])] });
    expect(measuredPhaseLoad(panel)).toEqual({ L1: 6.5, L2: 0, L3: 0 });
  });

  it('keeps cars on different phases apart, and a three-phase car on all three', () => {
    const panel = node({
      children: [
        circuit([
          station(12, [
            session(3, { sessionId: 'a', phases: 'L2' }),
            session(9, { sessionId: 'b', phases: 'L1L2L3' }),
          ]),
        ]),
      ],
    });
    expect(measuredPhaseLoad(panel)).toEqual({ L1: 3, L2: 6, L3: 3 });
  });

  it('spreads a draw whose phases are not known, and one no session explains', () => {
    const panel = node({
      children: [
        circuit([
          station(9, [session(3, { phases: 'L3' }), session(null, { sessionId: 'b' })]),
          station(3, [session(null)]),
        ]),
      ],
    });
    expect(measuredPhaseLoad(panel)).toEqual({ L1: 3, L2: 3, L3: 6 });
  });

  it('gives the only session all the station draws, also without a reading of its EVSE', () => {
    const load = (s: EvseSessionInfo) =>
      measuredPhaseLoad(node({ children: [circuit([station(6, [s])])] }));
    expect(load(session(null, { phases: 'L2' }))).toEqual({ L1: 0, L2: 6, L3: 0 });
    expect(load(session(4, { phases: 'L2' }))).toEqual({ L1: 0, L2: 6, L3: 0 });
  });

  it('counts a car on the phase it is measured on until it follows a phase choice', () => {
    const moving = session(6, { phases: 'L3', pendingPhases: 'L1' });
    const panel = node({ children: [circuit([station(6, [moving])])] });
    expect(measuredPhaseLoad(panel)).toEqual({ L1: 6, L2: 0, L3: 0 });
  });

  it('counts a single-phase car on a circuit of two phases on its own phase', () => {
    const load = (phases: string | null, phaseConnections: string) =>
      measuredPhaseLoad(
        node({
          children: [
            circuit([station(4.9, [session(4.9, { phases })], { circuitPhases: 2 })], {
              phaseConnections,
            }),
          ],
        }),
      );
    expect(load('L1', 'L1L2')).toEqual({ L1: 4.9, L2: 0, L3: 0 });
    expect(load('L2', 'L1L2')).toEqual({ L1: 0, L2: 4.9, L3: 0 });
    // The station's first line on a circuit of L2 and L3 is L2.
    expect(load('L1', 'L2L3')).toEqual({ L1: 0, L2: 4.9, L3: 0 });
    // On both phases, or not known: the current of the line to line power on each.
    for (const phases of ['L1L2', null]) {
      const both = load(phases, 'L1L2');
      expect(both.L1).toBeCloseTo(4.9 / Math.sqrt(3));
      expect(both.L2).toBeCloseTo(4.9 / Math.sqrt(3));
      expect(both.L3).toBe(0);
    }
  });

  it('counts a single-phase charger on the phase it is wired to', () => {
    const wired = station(4, [session(4)], {
      singlePhaseOnThreePhase: true,
      supplyPanelPhase: 'L2',
      circuitPhases: 1,
    });
    const panel = node({ children: [circuit([wired])] });
    expect(measuredPhaseLoad(panel)).toEqual({ L1: 0, L2: 4, L3: 0 });
  });

  it('adds the unmanaged loads of the panel and of its circuits', () => {
    const panel = node({
      unmanagedLoadKw: 15,
      children: [
        circuit([station(6, [session(6, { phases: 'L1' })])], { unmanagedLoadKw: 3 }),
        circuit([], { id: 'c2', phaseConnections: 'L2', unmanagedLoadKw: 2 }),
      ],
    });
    expect(measuredPhaseLoad(panel)).toEqual({ L1: 12, L2: 8, L3: 6 });
  });

  it('adds what the sub-panels below draw, by phase', () => {
    const sub = node({
      id: 'sub',
      children: [circuit([station(6, [session(6, { phases: 'L1' })])])],
    });
    const single = node({
      id: 'single',
      phases: 1,
      phaseConnections: 'L3',
      currentDrawKw: 5,
      unmanagedLoadKw: 1,
      children: [circuit([station(4, [session(4)])], { phases: 1 })],
    });
    expect(measuredPhaseLoad(node({ children: [sub, single] }))).toEqual({ L1: 6, L2: 0, L3: 5 });
  });
});
