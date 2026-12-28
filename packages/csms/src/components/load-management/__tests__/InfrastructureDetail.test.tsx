// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

import { ApiError } from '@/lib/api';
import { InfrastructureDetail, type InfrastructureSelection } from '../InfrastructureDetail';
import type { DetailNode } from '../infrastructure-detail-tree';
import { TransformerFacts } from '../TransformerFacts';
import type { CircuitStationStatus } from '../CircuitStationTable';
import type { TransformerItem } from '../load-management-types';
import { useAuth } from '@/lib/auth';

// The viewer may use the load management write controls these tests drive.
beforeEach(() => {
  useAuth.setState({ permissions: ['loadManagement:write'] });
});

const STATION: CircuitStationStatus = {
  id: 'sta_on',
  stationId: 'CS-ON',
  currentDrawKw: 3.2,
  allocatedLimitKw: 7.4,
  maxPowerKw: 7.4,
  loadPriority: 7,
  loadMinPowerKw: 2,
  minPowerApplies: true,
  rateUnit: 'A' as const,
  isOnline: true,
  hasActiveSession: false,
  balancingMode: 'station',
  limitReserved: false,
};

const PANEL: DetailNode = {
  type: 'panel',
  id: 'pnl_main',
  name: 'Main Switchboard',
  breakerRatingAmps: 800,
  voltageV: 277,
  phases: 3,
  maxContinuousKw: 532,
  safetyMarginKw: 0,
  oversubscriptionRatio: 1,
  currentDrawKw: 100,
  availableKw: 432,
  utilization: 0.19,
  totalConnectedKw: 0,
  phaseConnections: null,
  phaseLoad: null,
  perPhaseCapacityKw: null,
  circuits: [
    {
      id: 'cir_1',
      name: 'Circuit 1',
      breakerRatingAmps: 40,
      maxContinuousKw: 27.68,
      currentDrawKw: 3.2,
      availableKw: 24.48,
      unmanagedLoads: [],
      stations: [
        {
          id: 'sta_on',
          stationId: 'CS-ON',
          currentDrawKw: 3.2,
          allocatedLimitKw: 7.4,
          maxPowerKw: 7.4,
          isOnline: true,
          hasActiveSession: false,
          balancingMode: 'station',
        },
      ],
    },
  ],
  childPanels: [],
  unmanagedLoads: [],
};

const SERVICE: TransformerItem = {
  id: 'tfm_service',
  siteId: 'site1',
  kind: 'service',
  name: 'Utility Transformer',
  ratedKva: 500,
  phases: 3,
  secondaryVoltageV: 277,
  powerFactor: 0.95,
  loadingLimitPercent: 100,
  safetyMarginKw: 0,
  fedFromPanelId: null,
  maxContinuousKw: 475,
  panelIds: ['pnl_main'],
  sortOrder: 0,
};

const STEP_DOWN: TransformerItem = {
  ...SERVICE,
  id: 'tfm_sd',
  kind: 'step_down',
  name: 'Step Down T2',
  ratedKva: 75,
  secondaryVoltageV: 120,
  fedFromPanelId: 'pnl_main',
  maxContinuousKw: 71.25,
  panelIds: [],
};

function renderDetail(
  selection: InfrastructureSelection,
  options: { canWrite?: boolean; station?: typeof STATION; panel?: typeof PANEL } = {},
): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <InfrastructureDetail
          siteId="site1"
          selection={selection}
          hierarchy={[options.panel ?? PANEL]}
          stations={[options.station ?? STATION]}
          transformers={[SERVICE, STEP_DOWN]}
          canWrite={options.canWrite ?? true}
          strategy="priority_based"
          onRefresh={() => undefined}
          onSelect={() => undefined}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  useAuth.setState({ permissions: [] });
  cleanup();
  vi.clearAllMocks();
});

describe('InfrastructureDetail station', () => {
  it('shows an empty state without a selection', () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <InfrastructureDetail
            siteId="site1"
            selection={null}
            hierarchy={[PANEL]}
            stations={[STATION]}
            transformers={[]}
            canWrite
            strategy="priority_based"
            onRefresh={() => undefined}
            onSelect={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText('loadManagement.selectItem')).toBeTruthy();
  });

  it('shows the Station Limit table with its profile for a station held by one station limit', () => {
    renderDetail(
      { kind: 'station', id: 'sta_on' },
      {
        station: {
          ...STATION,
          stationLimit: {
            allocatedKw: 7.4,
            limitA: 8.9,
            rateUnit: 'A',
            status: 'accepted',
            profileId: 1000000000,
            profile: {
              evseId: 0,
              chargingProfile: {
                id: 1000000000,
                chargingProfilePurpose: 'ChargingStationMaxProfile',
              },
            },
            limitAt: null,
          },
        },
      },
    );
    expect(
      screen.getByRole('heading', { name: 'loadManagement.stationLimitProfiles' }),
    ).toBeTruthy();
    expect(screen.getByText('1000000000')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'loadManagement.viewProfileFor:{"target":"loadManagement.stationLimit"}',
      }),
    );
    expect(screen.getByRole('heading', { name: 'stations.chargingProfileDetails' })).toBeTruthy();
    expect(screen.getByText(/chargingProfilePurpose/)).toBeTruthy();
  });

  it('shows the session badge only while a session is active', () => {
    renderDetail({ kind: 'station', id: 'sta_on' });
    expect(screen.getByTestId('station-badge-online').textContent).toBe('status.online');
    expect(screen.queryByTestId('station-badge-session')).toBeNull();
    cleanup();
    renderDetail(
      { kind: 'station', id: 'sta_on' },
      { station: { ...STATION, hasActiveSession: true, limitReserved: true } },
    );
    const session = screen.getByTestId('station-badge-session');
    expect(session.textContent).toBe('loadManagement.activeSession');
    expect(session.getAttribute('title')).toBe('loadManagement.activeSessionHint');
    // Reserved power shows through the limit status, never a badge of its own.
    expect(screen.queryByTestId('station-badge-reserved')).toBeNull();
    expect(screen.queryByTestId('station-badge-backoff')).toBeNull();
  });

  it('shows no limit status badge or message while every limit is in force', () => {
    renderDetail({ kind: 'station', id: 'sta_on' }, { station: { ...STATION, limitStatus: [] } });
    expect(screen.queryByTestId('station-limit-status')).toBeNull();
    expect(screen.queryByTestId('station-limit-status-message')).toBeNull();
  });

  it.each([
    ['over_limit', 'error', 'destructive'],
    ['above_limit', 'error', 'destructive'],
    ['refused_retrying', 'warning', 'destructive'],
    ['no_reply_retrying', 'warning', 'destructive'],
    ['session_stop_refused', 'warning', 'destructive'],
    ['other_limit_found', 'warning', 'destructive'],
    ['offline_power_kept', 'warning', 'destructive'],
    ['waiting_for_reply', 'neutral', 'warning'],
    ['waiting_for_reading', 'neutral', 'warning'],
    ['held_for_limit_check', 'neutral', 'warning'],
  ] as const)(
    'shows %s as a badge and an inline message, no hover text',
    (state, severity, variant) => {
      renderDetail(
        { kind: 'station', id: 'sta_on' },
        { station: { ...STATION, limitStatus: [{ state, severity }] } },
      );
      const badge = screen.getByTestId('station-limit-status');
      expect(badge.getAttribute('data-state')).toBe(state);
      expect(badge.textContent).toBe(`loadManagement.limitStatus.${state}.label:{"stations":""}`);
      expect(badge.getAttribute('title')).toBeNull();
      expect(badge.className).toContain(`bg-${variant}`);
      const message = screen.getByTestId('station-limit-status-message');
      expect(message.getAttribute('role')).toBe('status');
      expect(message.className).toContain(`bg-${variant}/10`);
      expect(message.textContent).toBe(
        `loadManagement.limitStatus.${state}.summary:{"stations":""} ` +
          `loadManagement.limitStatus.${state}.meanwhile:{"stations":""}`,
      );
    },
  );

  it('names a reset limit as the cause in the message', () => {
    renderDetail(
      { kind: 'station', id: 'sta_on' },
      {
        station: {
          ...STATION,
          limitStatus: [{ state: 'waiting_for_reply', severity: 'neutral', cause: 'limit_reset' }],
        },
      },
    );
    expect(screen.getByTestId('station-limit-status-message').textContent).toBe(
      'loadManagement.limitStatus.resetCause loadManagement.limitStatus.resetMeanwhile',
    );
  });

  it('shows the most severe issue in full and each other issue in one sentence', () => {
    renderDetail(
      { kind: 'station', id: 'sta_on' },
      {
        station: {
          ...STATION,
          limitStatus: [
            { state: 'refused_retrying', severity: 'warning' },
            { state: 'raise_waiting', severity: 'neutral', stations: ['CS-A', 'CS-B'] },
          ],
        },
      },
    );
    const badge = screen.getByTestId('station-limit-status');
    expect(badge.textContent).toBe(
      'loadManagement.limitStatus.refused_retrying.label:{"stations":""}',
    );
    const others = screen.getByTestId('station-limit-status-others');
    expect(
      within(others)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['loadManagement.limitStatus.raise_waiting.summary:{"stations":"CS-A, CS-B"}']);
  });

  it('shows n/a for an unknown kind and limit unit, and max power unknown without a rating', () => {
    const unknown: CircuitStationStatus = { ...STATION, allocatedLimitKw: null, maxPowerKw: 0 };
    delete unknown.chargingKind;
    delete unknown.rateUnit;
    renderDetail({ kind: 'station', id: 'sta_on' }, { station: unknown });
    expect(screen.getByText('loadManagement.type').closest('div')?.textContent).toContain(
      'common.na',
    );
    expect(screen.queryByText('sites.levelL2')).toBeNull();
    expect(screen.getByTestId('circuit-station-rate-unit').textContent).toBe('common.na');
    expect(screen.getByText('stations.maxPowerUnknown')).toBeTruthy();
    expect(screen.queryByText(/0\.0 kW/)).toBeNull();
    cleanup();
    renderDetail(
      { kind: 'station', id: 'sta_on' },
      { station: { ...STATION, chargingKind: 'ac' } },
    );
    expect(screen.getByText('sites.levelL2')).toBeTruthy();
  });

  it('saves a priority change while the strategy is Priority Based', async () => {
    apiMock.patch.mockResolvedValue({});
    renderDetail({ kind: 'station', id: 'sta_on' });
    fireEvent.change(
      screen.getByRole('combobox', { name: 'loadManagement.priorityFor:{"stationId":"CS-ON"}' }),
      { target: { value: '9' } },
    );
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/sites/site1/stations/sta_on/load-priority', {
        loadPriority: 9,
      });
    });
  });

  it('saves Min Power on blur, shows Auto saved, and sends nothing above 1000 kW', async () => {
    apiMock.patch.mockResolvedValue({});
    renderDetail({ kind: 'station', id: 'sta_on' });
    const input = screen.getByLabelText('loadManagement.minPowerFor:{"stationId":"CS-ON"}');
    fireEvent.change(input, { target: { value: '2000' } });
    fireEvent.blur(input);
    // The value stays as typed, with the reason at the field.
    expect((input as HTMLInputElement).value).toBe('2000');
    expect(screen.getByText('validation.max:{"max":1000}').id).toBe(
      input.getAttribute('aria-describedby'),
    );
    fireEvent.change(input, { target: { value: '-1' } });
    expect(screen.queryByText('validation.max:{"max":1000}')).toBeNull();
    fireEvent.blur(input);
    expect(screen.getByText('validation.numberNegative')).toBeTruthy();
    expect(apiMock.patch).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '3.5' } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/sites/site1/stations/sta_on/load-min-power', {
        loadMinPowerKw: 3.5,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('min-power-auto-saved').textContent).toBe(
        'loadManagement.autoSaved',
      );
    });
    fireEvent.change(input, { target: { value: '4' } });
    expect(screen.queryByTestId('min-power-auto-saved')).toBeNull();
  });

  it.each(['5e', '7,,5', '-'])(
    'never clears Min Power for a text that is no number: %s',
    (text) => {
      renderDetail({ kind: 'station', id: 'sta_on' });
      const input = screen.getByLabelText<HTMLInputElement>(
        'loadManagement.minPowerFor:{"stationId":"CS-ON"}',
      );
      fireEvent.change(input, { target: { value: text } });
      fireEvent.blur(input);
      expect(input.value).toBe(text);
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(apiMock.patch).not.toHaveBeenCalled();
    },
  );

  it('takes a decimal comma in Min Power', async () => {
    apiMock.patch.mockResolvedValue({});
    renderDetail({ kind: 'station', id: 'sta_on' });
    const input = screen.getByLabelText('loadManagement.minPowerFor:{"stationId":"CS-ON"}');
    fireEvent.change(input, { target: { value: '7,5' } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/sites/site1/stations/sta_on/load-min-power', {
        loadMinPowerKw: 7.5,
      });
    });
  });

  it('shows a refused Min Power at the field until it changes, and saves 0 as no minimum', async () => {
    apiMock.patch.mockRejectedValueOnce(
      new ApiError(400, { error: 'above the station', code: 'LOAD_MIN_POWER_EXCEEDS_STATION' }),
    );
    renderDetail({ kind: 'station', id: 'sta_on' });
    const input = screen.getByLabelText<HTMLInputElement>(
      'loadManagement.minPowerFor:{"stationId":"CS-ON"}',
    );
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.blur(input);
    const message = await screen.findByText('above the station');
    expect(message.id).toBe(input.getAttribute('aria-describedby'));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    apiMock.patch.mockResolvedValue({});
    fireEvent.change(input, { target: { value: '0' } });
    await waitFor(() => {
      expect(screen.queryByText('above the station')).toBeNull();
    });
    fireEvent.blur(input);
    expect(input.value).toBe('');
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenLastCalledWith(
        '/v1/sites/site1/stations/sta_on/load-min-power',
        { loadMinPowerKw: null },
      );
    });
  });

  it('hides Min Power on a station without a DC EVSE: AC sessions keep their 6 A floor', () => {
    renderDetail(
      { kind: 'station', id: 'sta_on' },
      { station: { ...STATION, minPowerApplies: false, loadMinPowerKw: null } },
    );
    expect(screen.queryByTestId('min-power-field')).toBeNull();
    expect(screen.queryByLabelText('loadManagement.minPowerFor:{"stationId":"CS-ON"}')).toBeNull();
  });

  it('takes the station off the circuit when Remove is confirmed', async () => {
    apiMock.patch.mockResolvedValue({ id: 'sta_on', stationId: 'CS-ON', circuitId: null });
    renderDetail({ kind: 'station', id: 'sta_on' });
    fireEvent.click(screen.getByRole('button', { name: 'loadManagement.removeStation' }));
    const dialog = screen.getByRole('dialog', { name: 'loadManagement.removeStationTitle' });
    fireEvent.click(within(dialog).getByRole('button', { name: /loadManagement.removeStation/ }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/sites/site1/stations/sta_on/circuit', {
        circuitId: null,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('shows a station on no circuit without Remove and the load management fields', () => {
    const off = {
      ...PANEL,
      circuits: PANEL.circuits.map((c) => ({ ...c, stations: [] as typeof c.stations })),
    };
    const at = { kind: 'station', id: 'sta_on' } as const;
    renderDetail(at);
    expect(screen.getByTestId('balancing-method-row')).toBeTruthy();
    cleanup();
    // The reply after the removal: the station is still selected, its circuit has no station.
    renderDetail(at, { panel: off });
    expect(screen.getByText('loadManagement.stationNotOnCircuit')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'loadManagement.removeStation' })).toBeNull();
    expect(screen.queryByRole('button', { name: /common.save/ })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByTestId('min-power-field')).toBeNull();
    // What still holds for it: its facts, and the check to run before it is added.
    expect(screen.getByTestId('station-type-row')).toBeTruthy();
    expect(screen.getByTestId('circuit-station-run-limit-check')).toBeTruthy();
  });

  it('is read only without loadManagement:write', () => {
    renderDetail({ kind: 'station', id: 'sta_on' }, { canWrite: false });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'loadManagement.removeStation' })).toBeNull();
  });
});

describe('InfrastructureDetail nodes', () => {
  it('shows the transformer facts with its load per phase and its credit', () => {
    const transformerNode: DetailNode = {
      type: 'transformer',
      id: 'tfm_service',
      name: 'Utility Transformer',
      breakerRatingAmps: 0,
      voltageV: 277,
      phases: 3,
      maxContinuousKw: 475,
      safetyMarginKw: 0,
      oversubscriptionRatio: 1,
      currentDrawKw: 190,
      availableKw: 285,
      utilization: 0.4,
      totalConnectedKw: 0,
      phaseConnections: null,
      supplyCreditKw: 50,
      phaseLoad: { L1: 60, L2: 65, L3: 65 },
      perPhaseCapacityKw: 158.33,
      circuits: [],
      childPanels: [PANEL],
      unmanagedLoads: [],
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <InfrastructureDetail
            siteId="site1"
            selection={{ kind: 'transformer', id: 'tfm_service' }}
            hierarchy={[transformerNode]}
            stations={[]}
            transformers={[SERVICE]}
            canWrite={false}
            strategy="priority_based"
            onRefresh={() => undefined}
            onSelect={() => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText('500 kVA')).toBeTruthy();
    expect(screen.getByText('loadManagement.powerFactor')).toBeTruthy();
    expect(screen.getByText('0.95')).toBeTruthy();
    expect(screen.getByText('loadManagement.loadingLimit')).toBeTruthy();
    expect(screen.getByText('100%')).toBeTruthy();
    // Three-phase: one bar per phase, and the total with the local supply segment.
    expect(screen.getByText('L1')).toBeTruthy();
    expect(screen.getByText('L3')).toBeTruthy();
    expect(screen.getAllByTestId('power-bar-credit').length).toBe(1);
    expect(document.body.textContent).toContain('loadManagement.barLocalSupply50.0 kW');
    // No actions without loadManagement:write.
    expect(screen.queryByRole('button', { name: 'common.edit' })).toBeNull();
  });

  it('says before a panel is deleted that its sub-panels stay', () => {
    const ask = (panel: typeof PANEL): void => {
      renderDetail({ kind: 'panel', id: 'pnl_main' }, { panel });
      fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    };
    ask(PANEL);
    expect(screen.getByText('loadManagement.confirmDeletePanel')).toBeTruthy();
    cleanup();
    const sub = { ...PANEL, id: 'pnl_sub', name: 'Sub' };
    ask({ ...PANEL, childPanels: [sub] });
    expect(screen.getByText('loadManagement.confirmDeletePanelWithSubPanels')).toBeTruthy();
  });

  it('shows the capacity of a rated transformer that feeds no panel', () => {
    renderDetail({ kind: 'transformer', id: 'tfm_sd' });
    expect(screen.getByText('loadManagement.capacity')).toBeTruthy();
    expect(screen.getByText(/^71\.3 kW$/)).toBeTruthy();
  });

  it('deletes a transformer only after the confirmation', async () => {
    apiMock.delete.mockResolvedValue(undefined);
    renderDetail({ kind: 'transformer', id: 'tfm_service' });
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    expect(apiMock.delete).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('loadManagement.confirmDeleteTransformer')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /common.delete/ }));
    await waitFor(() => {
      expect(apiMock.delete).toHaveBeenCalledWith('/v1/sites/site1/transformers/tfm_service');
    });
  });

  it('shows a panel capacity without the draw text and its bars without help icons', () => {
    renderDetail({ kind: 'panel', id: 'pnl_main' });
    const detail = screen.getByTestId('infrastructure-detail');
    expect(within(detail).queryByText(/loadManagement\.drawValue/)).toBeNull();
    // Only the Capacity row keeps its calculation help; the bars and the badge carry none.
    expect(
      within(detail).getAllByRole('img', { name: /loadManagement\.formulaHelp/ }),
    ).toHaveLength(1);
  });

  it('shows a circuit capacity without the draw text and its bar without help icons', () => {
    renderDetail({ kind: 'circuit', id: 'cir_1' });
    const detail = screen.getByTestId('infrastructure-detail');
    expect(within(detail).queryByText(/loadManagement\.drawValue/)).toBeNull();
    // Only the Capacity row keeps its calculation help; the bar carries none.
    expect(
      within(detail).getAllByRole('img', { name: /loadManagement\.formulaHelp/ }),
    ).toHaveLength(1);
  });

  it('shows a transformer capacity without the draw text and its bars without help icons', () => {
    // Per-phase bars and a local supply credit, so every load bar is drawn.
    render(
      <div data-testid="transformer-facts">
        <TransformerFacts
          transformer={SERVICE}
          node={{
            ...PANEL,
            type: 'transformer',
            id: 'tfm_service',
            maxContinuousKw: 475,
            supplyCreditKw: 20,
            capacityKw: 495,
            phaseLoad: { L1: 30, L2: 40, L3: 30 },
            perPhaseCapacityKw: 158.3,
          }}
        />
      </div>,
    );
    const detail = screen.getByTestId('transformer-facts');
    expect(within(detail).getAllByText(/^loadManagement\.barLocalSupply$/)).toHaveLength(1);
    expect(within(detail).getByText('L1')).toBeTruthy();
    expect(within(detail).queryByText(/loadManagement\.drawValue/)).toBeNull();
    // Only the Capacity row keeps its calculation help; the load bars carry none.
    expect(
      within(detail).getAllByRole('img', { name: /loadManagement\.formulaHelp/ }),
    ).toHaveLength(1);
  });

  it('links a switchboard to a service transformer through Fed by Transformer', async () => {
    apiMock.patch.mockResolvedValue({ id: 'pnl_main' });
    renderDetail({ kind: 'panel', id: 'pnl_main' });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    const select = document.getElementById('panel-transformer') as HTMLSelectElement;
    // A top-level panel takes rated service transformers only.
    expect([...select.options].map((o) => o.value)).toEqual(['', 'tfm_service']);
    expect(select.value).toBe('tfm_service');
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledTimes(1);
    });
    expect(apiMock.patch.mock.calls[0]?.[0]).toBe('/v1/sites/site1/panels/pnl_main');
    const body = apiMock.patch.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body.transformerId).toBeNull();
    // The panel PATCH does not move a panel, so the form sends no parent.
    expect(body).not.toHaveProperty('parentPanelId');
  });

  it('offers a sub-panel the step-down transformers fed from its parent', async () => {
    apiMock.post.mockResolvedValue({ id: 'pnl_new' });
    renderDetail({ kind: 'panel', id: 'pnl_main' });
    fireEvent.click(screen.getByRole('button', { name: 'loadManagement.addSubPanel' }));
    // Add Sub-Panel starts with the panel as the parent.
    const parent = document.getElementById('parent-panel') as HTMLSelectElement;
    expect(parent.value).toBe('pnl_main');
    // The transformer node is not offered as a parent.
    expect([...parent.options].map((o) => o.value)).toEqual(['', 'pnl_main']);
    const select = document.getElementById('panel-transformer') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['', 'tfm_sd']);
    fireEvent.change(document.getElementById('panel-name') as HTMLInputElement, {
      target: { value: 'Level 2 Panel' },
    });
    fireEvent.change(select, { target: { value: 'tfm_sd' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledTimes(1);
    });
  });

  it('opens Add Circuit from the panel detail', () => {
    renderDetail({ kind: 'panel', id: 'pnl_main' });
    fireEvent.click(screen.getByRole('button', { name: 'loadManagement.addCircuit' }));
    const dialog = screen.getByRole('dialog', { name: 'loadManagement.addCircuit' });
    expect(within(dialog).getByRole('button', { name: /save/i })).toBeTruthy();
  });
});
