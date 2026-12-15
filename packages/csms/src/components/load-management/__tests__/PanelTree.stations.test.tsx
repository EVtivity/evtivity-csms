// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InfrastructureSelection } from '../InfrastructureDetail';
import { PanelTree } from '../PanelTree';

// The viewer may use the write controls these tests drive.
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({ permissions: ['loadManagement:write'] }),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

const ON_CIRCUIT = {
  id: 'sta_on',
  stationId: 'CS-ON',
  currentDrawKw: 0,
  allocatedLimitKw: null,
  maxPowerKw: 7.4,
  isOnline: true,
  hasActiveSession: false,
};
const OFF_CIRCUIT = {
  ...ON_CIRCUIT,
  id: 'sta_off',
  stationId: 'CS-OFF',
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A' as const,
};

const HIERARCHY = [
  {
    type: 'panel' as const,
    id: 'pnl_main',
    name: 'Main Panel',
    breakerRatingAmps: 200,
    voltageV: 240,
    phases: 1,
    maxContinuousKw: 38.4,
    safetyMarginKw: 0,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    currentDrawKw: 0,
    availableKw: 38.4,
    utilization: 0,
    totalConnectedKw: 7.4,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    circuits: [
      {
        id: 'cir_1',
        name: 'Circuit 1',
        breakerRatingAmps: 40,
        maxContinuousKw: 7.68,
        currentDrawKw: 0,
        availableKw: 7.68,
        stations: [ON_CIRCUIT],
        unmanagedLoads: [],
      },
    ],
    childPanels: [],
    unmanagedLoads: [],
  },
];

function renderTree(
  props: Partial<Parameters<typeof PanelTree>[0]> = {},
  onSelect: (selection: InfrastructureSelection) => void = () => undefined,
): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <PanelTree
          siteId="site1"
          hierarchy={HIERARCHY}
          stations={[OFF_CIRCUIT]}
          transformers={[]}
          selection={null}
          onSelect={onSelect}
          {...props}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PanelTree stations on a circuit', () => {
  it('puts the icon of each component kind left of its name', () => {
    const hierarchy = [
      {
        ...HIERARCHY[0],
        unmanagedLoads: [{ id: 1, name: 'HVAC', estimatedDrawKw: 2 }],
      },
    ] as Parameters<typeof PanelTree>[0]['hierarchy'];
    renderTree({ hierarchy });
    const iconBefore = (label: string, kind: string, named = false): void => {
      const name = screen.getByText(label);
      const icon = name.previousElementSibling;
      // A managed station icon carries its limit status in its color and shape, so it is named; the others are decoration.
      expect(icon?.getAttribute('data-testid')).toBe(
        named ? `tree-node-status-${kind}` : `tree-node-icon-${kind}`,
      );
      if (named) {
        expect(icon?.getAttribute('role')).toBe('img');
        expect(icon?.getAttribute('aria-label')).toBeTruthy();
      } else {
        expect(icon?.getAttribute('aria-hidden')).toBe('true');
      }
    };
    iconBefore('Main Panel', 'panel');
    iconBefore('Circuit 1', 'circuit');
    iconBefore('CS-ON', 'station', true);
    iconBefore('HVAC', 'unmanaged');
    fireEvent.click(screen.getByRole('radio', { name: 'loadManagement.unmanagedStations' }));
    iconBefore('CS-OFF', 'station');
  });

  it('filters the tree with the search bar', async () => {
    renderTree();
    const search = screen.getByPlaceholderText('loadManagement.searchComponents');
    fireEvent.change(search, { target: { value: 'CS-ON' } });
    await waitFor(() => {
      expect(screen.queryByText('CS-OFF')).toBeNull();
      expect(screen.queryByText('loadManagement.stationsNotOnCircuit')).toBeNull();
    });
    expect(screen.getByText('CS-ON')).toBeTruthy();
    expect(screen.getByText('Main Panel')).toBeTruthy();
  });

  it('lists stations not on a circuit in the Unmanaged view, without row controls', () => {
    renderTree();
    expect(screen.queryByText('CS-OFF')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'loadManagement.unmanagedStations' }));
    expect(screen.getByText('CS-OFF')).toBeTruthy();
    expect(screen.queryByTestId('circuit-station-CS-OFF')).toBeNull();
  });

  it('shows only the online and offline status on the station row', () => {
    renderTree({}, () => undefined);
    const row = screen.getByTestId('circuit-station-CS-ON');
    expect(within(row).getByText('status.online')).toBeTruthy();
    expect(within(row).queryByTestId('circuit-station-reserved')).toBeNull();
  });

  it('keeps the station row clean when its value is reserved, not sent', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hierarchy = [
      {
        ...HIERARCHY[0],
        circuits: [
          {
            id: 'cir_1',
            name: 'Circuit 1',
            breakerRatingAmps: 40,
            maxContinuousKw: 7.68,
            currentDrawKw: 0,
            availableKw: 7.68,
            stations: [{ ...ON_CIRCUIT, allocatedLimitKw: 7.4, limitReserved: true }],
            unmanagedLoads: [],
          },
        ],
      },
    ];
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <PanelTree
            siteId="site1"
            hierarchy={hierarchy as Parameters<typeof PanelTree>[0]['hierarchy']}
            stations={[OFF_CIRCUIT]}
            transformers={[]}
            selection={null}
            onSelect={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const row = screen.getByTestId('circuit-station-CS-ON');
    expect(within(row).queryByTestId('circuit-station-reserved')).toBeNull();
  });

  it('selects the station row', () => {
    const onSelect = vi.fn();
    renderTree({}, onSelect);
    fireEvent.click(screen.getByTestId('circuit-station-CS-ON'));
    expect(onSelect).toHaveBeenCalledWith({ kind: 'station', id: 'sta_on' });
  });

  it('selects a station that is not on a circuit', () => {
    const onSelect = vi.fn();
    renderTree({}, onSelect);
    fireEvent.click(screen.getByRole('radio', { name: 'loadManagement.unmanagedStations' }));
    fireEvent.click(screen.getByText('CS-OFF'));
    expect(onSelect).toHaveBeenCalledWith({ kind: 'station', id: 'sta_off' });
  });

  it('opens the nodes above a focused station so its row shows', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <PanelTree
            siteId="site1"
            hierarchy={HIERARCHY}
            stations={[OFF_CIRCUIT]}
            transformers={[]}
            selection={null}
            onSelect={() => undefined}
            focusStationId={ON_CIRCUIT.id}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('circuit-station-CS-ON').id).toBe(`lm-station-${ON_CIRCUIT.id}`);
    expect(scroll).toHaveBeenCalled();
  });
});
