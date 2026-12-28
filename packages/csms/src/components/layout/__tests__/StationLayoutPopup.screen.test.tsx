// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && 'source' in opts ? `${key}:${String(opts['source'])}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => false };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { chargerMaxPowerKw, StationLayoutPopup } from '../StationLayoutPopup';
import type { LayoutStation } from '../StationCard';

function station(overrides: Partial<LayoutStation> = {}): LayoutStation {
  return {
    id: 'sta_1',
    stationId: 'CS-1',
    model: null,
    status: 'available',
    isOnline: true,
    securityProfile: 1,
    positionX: 20,
    positionY: 20,
    placed: true,
    chargingKind: 'ac',
    cellular: false,
    inMaintenance: false,
    displayMessage: null,
    evses: [],
    ...overrides,
  };
}

function renderPopup(s: LayoutStation) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <StationLayoutPopup station={s} onClose={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('layout popup charger screen', () => {
  it('shows what the screen shows and where it comes from', () => {
    renderPopup(
      station({
        screenMessage: {
          text: 'Acme\nCS-1\nPlug in to start',
          source: 'station_message_template',
        },
      }),
    );
    const block = screen.getByTestId('layout-screen-message');
    expect(block.getAttribute('aria-label')).toBe('sites.layoutView.screenShows');
    within(block).getByText('sites.layoutView.screenShows');
    expect(block.querySelector('.whitespace-pre-line')?.textContent).toBe(
      'Acme\nCS-1\nPlug in to start',
    );
    within(block).getByText(
      'sites.layoutView.screenSourceLabel:sites.layoutView.screenSource.station_message_template',
    );
  });

  it('keeps the display message row next to the screen text', () => {
    renderPopup(
      station({
        displayMessage: 'Free charging today',
        screenMessage: { text: 'Free charging today', source: 'display_message' },
      }),
    );
    expect(screen.getByLabelText('sites.layoutView.displayMessage').textContent).toBe(
      'Free charging today',
    );
    screen.getByText(
      'sites.layoutView.screenSourceLabel:sites.layoutView.screenSource.display_message',
    );
  });

  it('shows no screen block without a screen message (older replies, the day replay)', () => {
    renderPopup(station());
    expect(screen.queryByTestId('layout-screen-message')).toBeNull();
  });
});

describe('the most a charger can draw', () => {
  const evse = (evseId: number, ratings: (number | null)[], more = {}) => ({
    evseId,
    status: 'available',
    connectors: ratings.map((maxPowerKw, i) => ({
      connectorId: i + 1,
      connectorType: 'Type2',
      maxPowerKw,
      status: 'available',
      isPluggedIn: false,
      energyDeliveredWh: null,
    })),
    ...more,
  });
  const load = (stationMaxKw: number, capKw: number | null = null) => ({
    stationMaxKw,
    maxPowerParts: { units: [{ unitId: 'unt_1', capKw }] },
  });

  it('adds the highest connector of each EVSE in service', () => {
    const evses = [evse(1, [11, 22]), evse(2, [22]), evse(3, [350], { retired: true })];
    expect(chargerMaxPowerKw({ evses })).toBe(44);
    renderPopup(station({ evses }));
    expect(screen.getByTestId('station-layout-popup').textContent).toContain('0.0 / 44 kW');
  });

  it('is unknown while an EVSE has no rating, as load management counts it', () => {
    expect(chargerMaxPowerKw({ evses: [evse(1, [22]), evse(2, [null])] })).toBeNull();
    expect(chargerMaxPowerKw({ evses: [evse(1, [22])] }, load(0))).toBeNull();
    expect(chargerMaxPowerKw({ evses: [] })).toBeNull();
  });

  it('takes the figure of load management, and holds a unit to its box', () => {
    const evses = [evse(1, [22]), evse(2, [22])];
    expect(chargerMaxPowerKw({ evses }, load(35.3))).toBe(35.3);
    const unitCharger = { unitId: 'unt_1' } as NonNullable<LayoutStation['unitCharger']>;
    expect(chargerMaxPowerKw({ evses, unitCharger }, load(70, 17.7))).toBe(17.7);
    expect(chargerMaxPowerKw({ evses, unitCharger }, load(70))).toBe(44);
  });
});
