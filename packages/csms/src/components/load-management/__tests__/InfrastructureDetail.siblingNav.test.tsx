// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { InfrastructureDetail, type InfrastructureSelection } from '../InfrastructureDetail';
import type { DetailCircuit, DetailNode } from '../infrastructure-detail-tree';
import type { CircuitStationStatus } from '../CircuitStationTable';
import type { TransformerItem } from '../load-management-types';
import { infrastructureSiblings } from '../infrastructure-siblings';

function station(id: string, extra: Partial<CircuitStationStatus> = {}): CircuitStationStatus {
  return {
    id,
    stationId: id.toUpperCase(),
    currentDrawKw: 0,
    allocatedLimitKw: null,
    maxPowerKw: 7.4,
    isOnline: true,
    hasActiveSession: false,
    balancingMode: 'station',
    ...extra,
  };
}

function circuit(id: string, stations: CircuitStationStatus[]): DetailCircuit {
  return {
    id,
    name: `Circuit ${id}`,
    breakerRatingAmps: 40,
    maxContinuousKw: 27.68,
    currentDrawKw: 0,
    availableKw: 27.68,
    unmanagedLoads: [],
    stations,
  };
}

function panel(id: string, circuits: DetailCircuit[], childPanels: DetailNode[] = []): DetailNode {
  return {
    type: 'panel',
    id,
    name: `Panel ${id}`,
    breakerRatingAmps: 400,
    voltageV: 277,
    phases: 3,
    maxContinuousKw: 266,
    safetyMarginKw: 0,
    oversubscriptionRatio: 1,
    currentDrawKw: 0,
    availableKw: 266,
    utilization: 0,
    totalConnectedKw: 0,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    circuits,
    childPanels,
    unmanagedLoads: [],
  };
}

const STA_A = station('sta_a');
const STA_B = station('sta_b');
const STA_C = station('sta_c');
const STA_LONE = station('sta_lone');
const STA_UNITS = station('sta_units', { usesUnits: true });
// Panel 1 holds circuits c1 (stations a, b, c), c2 (one station) and c3 (a station with units).
const HIERARCHY: DetailNode[] = [
  panel('p1', [
    circuit('c1', [STA_A, STA_B, STA_C]),
    circuit('c2', [STA_LONE]),
    circuit('c3', [STA_UNITS]),
  ]),
];
const STATIONS = [STA_A, STA_B, STA_C, STA_LONE, STA_UNITS];

function transformer(id: string, panelIds: string[]): TransformerItem {
  return {
    id,
    siteId: 'site1',
    kind: 'service',
    name: `Transformer ${id}`,
    ratedKva: 500,
    phases: 3,
    secondaryVoltageV: 277,
    powerFactor: 0.95,
    loadingLimitPercent: 100,
    safetyMarginKw: 0,
    fedFromPanelId: null,
    maxContinuousKw: 475,
    panelIds,
    sortOrder: 0,
  };
}

function Harness({
  initial,
  onSelect,
}: {
  initial: InfrastructureSelection;
  onSelect: (s: InfrastructureSelection) => void;
}): React.JSX.Element {
  const [selection, setSelection] = useState<InfrastructureSelection>(initial);
  return (
    <InfrastructureDetail
      siteId="site1"
      selection={selection}
      hierarchy={HIERARCHY}
      stations={STATIONS}
      transformers={[]}
      canWrite={false}
      strategy="equal_share"
      onRefresh={() => undefined}
      onSelect={(s) => {
        onSelect(s);
        setSelection(s);
      }}
    />
  );
}

function renderDetail(initial: InfrastructureSelection, onSelect = vi.fn()): typeof onSelect {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Harness initial={initial} onSelect={onSelect} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return onSelect;
}

function prev(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'loadManagement.previousItem' });
}
function next(): HTMLButtonElement {
  return screen.getByRole('button', { name: 'loadManagement.nextItem' });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('detail pane previous and next arrows', () => {
  it('shows both arrows disabled on an item without siblings, right after its name', () => {
    for (const selection of [{ kind: 'panel', id: 'p1' }] as const) {
      renderDetail(selection);
      const nav = screen.getByTestId('sibling-nav');
      expect(prev().disabled).toBe(true);
      expect(next().disabled).toBe(true);
      // The arrows follow the header title, not the actions at the far right.
      expect(nav.previousElementSibling?.textContent).toBe('Panel p1');
      cleanup();
    }
  });

  it('disables previous on the first sibling and next on the last', () => {
    renderDetail({ kind: 'station', id: 'sta_a' });
    expect(prev().disabled).toBe(true);
    expect(next().disabled).toBe(false);
    cleanup();
    renderDetail({ kind: 'station', id: 'sta_units' });
    expect(prev().disabled).toBe(false);
    expect(next().disabled).toBe(true);
    cleanup();
    renderDetail({ kind: 'station', id: 'sta_b' });
    expect(prev().disabled).toBe(false);
    expect(next().disabled).toBe(false);
  });

  it('selects the next and previous sibling in tree order through the tree setter', () => {
    const onSelect = renderDetail({ kind: 'station', id: 'sta_a' });
    fireEvent.click(next());
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'station', id: 'sta_b' });
    expect(screen.getByText('STA_B')).toBeTruthy();
    fireEvent.click(next());
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'station', id: 'sta_c' });
    fireEvent.click(prev());
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'station', id: 'sta_b' });
  });

  it('moves a station alone on its circuit to the stations of the sibling circuits', () => {
    // CS-0281 sat alone on its circuit and its arrows went nowhere (owner 2026-12-02).
    const onSelect = renderDetail({ kind: 'station', id: 'sta_lone' });
    expect(prev().disabled).toBe(false);
    expect(next().disabled).toBe(false);
    fireEvent.click(prev());
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'station', id: 'sta_c' });
    cleanup();
    const onSelectNext = renderDetail({ kind: 'station', id: 'sta_lone' });
    fireEvent.click(next());
    expect(onSelectNext).toHaveBeenLastCalledWith({ kind: 'station', id: 'sta_units' });
  });

  it('moves between the circuits of one panel', () => {
    const onSelect = renderDetail({ kind: 'circuit', id: 'c2' });
    fireEvent.click(prev());
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'circuit', id: 'c1' });
    expect(screen.getByText('Circuit c1')).toBeTruthy();
  });

  it.each([
    ['dc', true],
    ['ac', false],
  ])('says when a box has an AC budget over %s connectors alone', async (chargingKind, shown) => {
    apiMock.get.mockResolvedValue({
      stationId: 'sta_units',
      defaultPhases: 3,
      units: [
        {
          unitId: 'unt_1',
          name: 'Box 1',
          evseNumbers: [1],
          chargingKind,
          budget: { kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
        },
      ],
    });
    renderDetail({ kind: 'unit', id: 'unt_1', stationId: 'sta_units' });
    await screen.findByText('Box 1');
    expect(screen.queryByText('loadManagement.unitBudgetAcOnDc') != null).toBe(shown);
  });

  it('moves between the units of one station', async () => {
    apiMock.get.mockResolvedValue({
      stationId: 'sta_units',
      defaultPhases: 3,
      units: [
        { unitId: 'unt_1', name: 'Box 1', chargingKind: 'ac', budget: null },
        { unitId: 'unt_2', name: 'Box 2', chargingKind: 'ac', budget: null },
      ],
    });
    const onSelect = renderDetail({ kind: 'unit', id: 'unt_1', stationId: 'sta_units' });
    await waitFor(() => {
      expect(screen.getByText('Box 1')).toBeTruthy();
    });
    expect(prev().disabled).toBe(true);
    fireEvent.click(next());
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: 'unit',
      id: 'unt_2',
      stationId: 'sta_units',
    });
    expect(screen.getByText('Box 2')).toBeTruthy();
    expect(next().disabled).toBe(true);
    expect(screen.getByTestId('sibling-nav').previousElementSibling?.textContent).toBe('Box 2');
  });
});

describe('infrastructureSiblings', () => {
  it('lists the same kind under the same parent only', () => {
    const sub = panel('sub', []);
    const tx: DetailNode = { ...panel('tx_sd', []), type: 'transformer', childPanels: [sub] };
    const tree: DetailNode[] = [
      { ...panel('tx_a', []), type: 'transformer', childPanels: [panel('p_a', [], [tx])] },
      { ...panel('tx_b', []), type: 'transformer' },
      panel('p_root', []),
    ];
    expect(infrastructureSiblings({ kind: 'transformer', id: 'tx_a' }, tree, [], [])).toEqual([
      { kind: 'transformer', id: 'tx_a' },
      { kind: 'transformer', id: 'tx_b' },
    ]);
    // A panel beside the transformers at the top level has no panel sibling there.
    expect(infrastructureSiblings({ kind: 'panel', id: 'p_root' }, tree, [], [])).toEqual([
      { kind: 'panel', id: 'p_root' },
    ]);
    expect(infrastructureSiblings({ kind: 'transformer', id: 'tx_sd' }, tree, [], [])).toEqual([
      { kind: 'transformer', id: 'tx_sd' },
    ]);
  });

  it('gives an unlinked transformer the other unlinked ones and a station on no circuit the others', () => {
    const linked = transformer('tx_linked', []);
    const tree: DetailNode[] = [{ ...panel('tx_linked', []), type: 'transformer' }];
    const loose = [transformer('tx_1', []), linked, transformer('tx_2', [])];
    expect(infrastructureSiblings({ kind: 'transformer', id: 'tx_2' }, tree, [], loose)).toEqual([
      { kind: 'transformer', id: 'tx_1' },
      { kind: 'transformer', id: 'tx_2' },
    ]);
    const free = [station('sta_x'), STA_A, station('sta_y')];
    expect(infrastructureSiblings({ kind: 'station', id: 'sta_y' }, HIERARCHY, free, [])).toEqual([
      { kind: 'station', id: 'sta_x' },
      { kind: 'station', id: 'sta_y' },
    ]);
  });
});
