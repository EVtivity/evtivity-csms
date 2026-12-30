// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Station Data list of the NEVI tab: a failed load says so, and a person without
// stations:read sees the stations that have data instead of an error.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({
  ...{ get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn() },
  stationsRead: true,
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: { max?: number }) =>
      values?.max == null ? key : `${key} ${String(values.max)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get: h.get, post: h.post, patch: h.patch, put: h.put, delete: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) => permission !== 'stations:read' || h.stationsRead,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { NeviComplianceTab } from '../NeviComplianceTab';

const DATA = {
  data: [{ stationId: 'sta_1', stationName: 'CS-1', operatorName: 'Operator One' }],
  outagesRecordedFrom: null,
};

async function openTab(tab: string): Promise<void> {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <NeviComplianceTab />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('tab', { name: tab }));
}
const openStationData = (): Promise<void> => openTab('nevi.stationDataTab');
/** The messages at a field. */
const errorAt = (label: string): string =>
  (screen.getByLabelText(label).getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.stationsRead = true;
});

describe('NEVI station data', () => {
  it.each(['/v1/stations', '/v1/nevi/station-data'])(
    'says that the list did not load when %s fails, and loads it with Retry',
    async (failing) => {
      let down = true;
      h.get.mockImplementation((url: string) => {
        if (down && url.startsWith(failing)) return Promise.reject(new Error('down'));
        return Promise.resolve(
          url.startsWith('/v1/stations')
            ? { data: [{ id: 'sta_1', stationId: 'CS-1' }], total: 1 }
            : DATA,
        );
      });
      await openStationData();
      const retry = await screen.findByRole('button', { name: 'common.retry' });
      expect(screen.queryByText('nevi.noStationData')).toBeNull();
      expect(screen.queryByText('CS-1')).toBeNull();
      down = false;
      fireEvent.click(retry);
      expect(await screen.findByText('Operator One')).toBeDefined();
    },
  );

  it('names every field that is too long, and sends nothing', async () => {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/stations')
          ? { data: [{ id: 'sta_1', stationId: 'CS-1' }], total: 1 }
          : DATA,
      ),
    );
    h.put.mockResolvedValue({});
    await openStationData();
    fireEvent.click(await screen.findByRole('button', { name: 'nevi.editStationData' }));
    const FIELDS = [
      ['nevi.operatorName', 255],
      ['nevi.operatorAddress', 500],
      ['nevi.operatorPhone', 50],
      ['nevi.derType', 100],
    ] as const;
    const enter = (label: string, value: string): void => {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    };
    for (const [label, most] of FIELDS) enter(label, '1'.repeat(most + 1));
    // An email address has a limit of its own.
    enter('nevi.operatorEmail', `${'a'.repeat(256)}@example.com`);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await screen.findByText('validation.maxLength 50');
    for (const [label, most] of FIELDS) {
      expect(errorAt(label), label).toContain(`validation.maxLength ${String(most)}`);
    }
    expect(errorAt('nevi.operatorEmail')).toContain('validation.maxLength 254');
    expect(h.put).not.toHaveBeenCalled();
    for (const [label, most] of FIELDS) enter(label, '1'.repeat(most));
    enter('nevi.operatorEmail', 'ops@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(h.put).toHaveBeenCalledTimes(1);
    });
  });

  it('lists the stations that have data to a person without stations:read', async () => {
    h.stationsRead = false;
    h.get.mockResolvedValue(DATA);
    await openStationData();
    expect(await screen.findByText('CS-1')).toBeDefined();
    expect(h.get.mock.calls.every(([url]) => !String(url).startsWith('/v1/stations'))).toBe(true);
  });

  it('shows the costs as money in the company currency', async () => {
    const costs = { installationCost: '50000', maintenanceCostAnnual: '1200.5' };
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/stations')
          ? { data: [{ id: 'sta_1', stationId: 'CS-1' }], total: 1 }
          : url === '/v1/portal/branding'
            ? { currency: 'EUR' }
            : { ...DATA, data: [{ ...DATA.data[0], ...costs }] },
      ),
    );
    await openStationData();
    expect(await screen.findByText('€50,000.00')).toBeDefined();
    expect(screen.getByText('€1,200.50')).toBeDefined();
  });
});

describe('NEVI excluded downtime', () => {
  const RECORD = {
    ...{ id: 7, stationId: 'sta_1', stationName: 'CS-1', evseId: 1, reason: 'vandalism' },
    ...{ startedAt: '2026-11-10T17:00:00.000Z', endedAt: null, notes: null },
  };
  const openRecord = async (): Promise<void> => {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/nevi/excluded-downtime') ? { data: [RECORD], total: 1 } : DATA,
      ),
    );
    await openTab('nevi.downtimeTab');
    fireEvent.click(await screen.findByRole('button', { name: 'nevi.editDowntime' }));
  };
  const enter = (label: string, value: string): void => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  };
  const save = (): void => {
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  };

  it('refuses an EVSE ID that is no whole number from 1 and long notes at their fields', async () => {
    await openRecord();
    for (const evse of ['0', '1.5']) {
      enter('nevi.evseId', evse);
      save();
      expect(errorAt('nevi.evseId'), evse).toContain('validation.wholeNumberRange');
    }
    enter('nevi.evseId', '1');
    enter('nevi.notes', 'n'.repeat(1001));
    save();
    expect(errorAt('nevi.evseId')).not.toContain('validation');
    expect(errorAt('nevi.notes')).toContain('validation.maxLength 1000');
    expect(h.patch).not.toHaveBeenCalled();
  });

  it('marks the EVSE that the station does not have, until another one is entered', async () => {
    h.patch.mockRejectedValue(
      new ApiError(404, { error: 'EVSE not found', code: 'EVSE_NOT_FOUND' }),
    );
    await openRecord();
    enter('nevi.evseId', '99');
    save();
    await waitFor(() => {
      expect(errorAt('nevi.evseId')).toContain('EVSE not found');
    });
    expect(screen.getAllByText('EVSE not found')).toHaveLength(1);
    enter('nevi.evseId', '2');
    expect(errorAt('nevi.evseId')).not.toContain('EVSE not found');
  });
});
