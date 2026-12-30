// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, toastMock } = vi.hoisted(() => {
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
    toastMock: vi.fn(),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key} ${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { ApiError } from '@/lib/api';
import { StationUnitTree } from '@/components/station/StationUnitTree';
import { InfrastructureDetail } from '../InfrastructureDetail';
import { LoadManagement } from '../LoadManagement';
import { UnitBudgetDialog } from '../UnitBudgetDialog';

const TAB = '/stations/sta_1?tab=connectors';
const REFUSED = new ApiError(400, {
  error: 'refused',
  code: 'UNIT_RATING_NEEDS_EVSE_VALUES',
  details: { evses: ['1', '3'] },
});
const MISSING = {
  stationDbId: 'sta_1',
  stationId: 'CS-1',
  unitId: 'unt_1',
  unitName: 'Box 1',
  evseNumbers: [1, 3],
};

function show(ui: ReactElement): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </MemoryRouter>,
  );
}

/** Names both EVSEs and links to the tab where their values are entered. */
function expectNotice(notice: HTMLElement): void {
  expect(notice.getAttribute('role')).toBe('alert');
  expect(notice.textContent).toContain('loadManagement.unitRatingMissingLead');
  const link = within(notice).getByRole('link');
  expect(link.textContent).toBe('charts.evse {"id":1}, charts.evse {"id":3}');
  expect(link.getAttribute('href')).toBe(TAB);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the notice of a unit rating that may not be held', () => {
  const page = (unitsWithoutRatings?: unknown[]) => ({
    config: { strategy: 'equal_share', isEnabled: false },
    hierarchy: [],
    stations: [],
    unboundBreach: null,
    unitsWithoutRatings,
  });

  it('shows on the Load Management page while an EVSE has no value', async () => {
    apiMock.get.mockResolvedValue(page([MISSING]));
    show(<LoadManagement siteId="sit_1" />);
    const notice = await screen.findByTestId('unit-ratings-missing');
    expectNotice(notice);
    expect(within(notice).getByRole('listitem').textContent).toContain('CS-1, Box 1');
  });

  it('is gone once every value is entered', async () => {
    apiMock.get.mockResolvedValue(page([]));
    show(<LoadManagement siteId="sit_1" />);
    await screen.findAllByText('loadManagement.electricalInfrastructure');
    expect(screen.queryByTestId('unit-ratings-missing')).toBeNull();
  });

  it('shows on the card of its unit only', async () => {
    const units = ['unt_1', 'unt_2'].map((unitId) => ({
      unitId,
      name: unitId,
      evseNumbers: [1, 3],
      chargingKind: 'ac',
      budget: { kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    }));
    apiMock.get.mockResolvedValue({ stationId: 'sta_1', defaultPhases: 3, units });
    for (const [unitId, shown] of [
      ['unt_1', true],
      ['unt_2', false],
    ] as const) {
      show(
        <InfrastructureDetail
          siteId="sit_1"
          selection={{ kind: 'unit', id: unitId, stationId: 'sta_1' }}
          hierarchy={[]}
          stations={[{ id: 'sta_1', stationId: 'CS-1', usesUnits: true } as never]}
          transformers={[]}
          canWrite
          unitsWithoutRatings={[MISSING]}
          strategy="equal_share"
          onRefresh={() => undefined}
          onSelect={() => undefined}
        />,
      );
      await screen.findByTestId('unit-budget-value');
      if (shown) expectNotice(screen.getByTestId('unit-ratings-missing'));
      else expect(screen.queryByTestId('unit-ratings-missing')).toBeNull();
      cleanup();
    }
  });
});

describe('the unit cards of a station', () => {
  const unit = (id: string, evsesWithoutRating: number[]) => ({
    id,
    stationId: 'sta_1',
    name: id,
    sortOrder: 0,
    evseIds: [],
    evseNumbers: [],
    evsesWithoutRating,
  });
  const tree = () => {
    show(
      <StationUnitTree
        stationId="sta_1"
        evses={[
          { evseId: 1, unitId: null, connectors: [] },
          { evseId: 2, unitId: null, connectors: [] },
        ]}
        units={[unit('unt_1', [1, 3]), unit('unt_2', [])]}
        station={{ status: 'available', statusReason: null, isOnline: true }}
        renderEvse={(evse) => <p key={evse.evseId}>{evse.evseId}</p>}
      />,
    );
  };

  it('show the notice on the unit with an EVSE without a value', () => {
    tree();
    expectNotice(
      within(screen.getByTestId('station-unit-unt_1')).getByTestId('unit-ratings-missing'),
    );
    expect(
      within(screen.getByTestId('station-unit-unt_2')).queryByTestId('unit-ratings-missing'),
    ).toBeNull();
  });

  it('say in the window which EVSE lacks its value, until another EVSE is picked', async () => {
    apiMock.put.mockRejectedValue(REFUSED);
    tree();
    const card = within(screen.getByTestId('station-unit-unt_2'));
    fireEvent.click(card.getByRole('button', { name: 'stationUnits.assignEvse' }));
    const evse = await screen.findByLabelText('stationUnits.evse');
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(evse, { target: { value: '1' } });
    fireEvent.submit(evse.closest('form') as HTMLFormElement);
    const alert = await dialog.findByRole('alert');
    expect(within(alert).getByRole('link').getAttribute('href')).toBe(TAB);
    expect(toastMock).not.toHaveBeenCalled();
    fireEvent.change(evse, { target: { value: '2' } });
    await waitFor(() => {
      expect(dialog.queryByRole('alert')).toBeNull();
    });
  });
});

describe('UnitBudgetDialog', () => {
  it('names the EVSEs without a value and links to them', async () => {
    apiMock.put.mockRejectedValue(REFUSED);
    show(
      <UnitBudgetDialog
        siteId="sit_1"
        stationId="sta_1"
        unit={{
          unitId: 'unt_1',
          name: 'Box 1',
          evseNumbers: [1, 3],
          chargingKind: 'ac',
          budget: null,
        }}
        defaultPhases={3}
        open
        onClose={() => undefined}
      />,
    );
    const current = screen.getByLabelText('loadManagement.unitBudgetMaxCurrent');
    fireEvent.change(current, { target: { value: '32' } });
    fireEvent.submit(current.closest('form') as HTMLFormElement);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('refused');
    expect(within(alert).getByRole('link').getAttribute('href')).toBe(TAB);
  });
});
