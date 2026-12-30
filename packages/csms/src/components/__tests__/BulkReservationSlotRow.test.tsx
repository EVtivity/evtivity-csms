// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, membersMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  membersMock: vi.fn<(url: string) => Promise<unknown>>(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// The member search has its own mock, so `getMock` answers the connectors only.
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    get: (url: string): unknown => (url.includes('/drivers?') ? membersMock(url) : getMock(url)),
  },
}));
vi.mock('@/components/station-combobox', () => ({ StationCombobox: () => <div /> }));
vi.mock('@/navigation/route-access', () => ({
  useCanReadSource: () => true,
  useCanUseLookup: () => false,
}));

import {
  BulkReservationSlotRow,
  type BulkReservationSlotState,
} from '../fleet/BulkReservationSlotRow';

const STATION = { id: 'sta_1', stationId: 'CS-001' } as BulkReservationSlotState['station'];

const EVSES = [
  {
    id: 'evse_1',
    evseId: 1,
    connectors: [{ id: 'c1', connectorId: 1, connectorType: 'CCS2', maxPowerKw: '150' }],
  },
  {
    id: 'evse_2',
    evseId: 2,
    connectors: [{ id: 'c2', connectorId: 1, connectorType: 'CCS2', maxPowerKw: null }],
  },
];

function renderRow(
  slot: BulkReservationSlotState,
  takenEvses?: ReadonlySet<number>,
  submitted = false,
): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BulkReservationSlotRow
        fleetId="flt_1"
        slot={slot}
        onChange={() => undefined}
        onRemove={null}
        takenEvses={takenEvses}
        stationShared={takenEvses != null}
        submitted={submitted}
      />
    </QueryClientProvider>,
  );
}

function connectorSelect(): HTMLSelectElement {
  return screen.getByLabelText('reservations.connector');
}

beforeEach(() => {
  getMock.mockReset();
  membersMock.mockReset().mockResolvedValue({ data: [], total: 0 });
});

afterEach(() => {
  cleanup();
});

describe('BulkReservationSlotRow', () => {
  it('asks for a station first', () => {
    renderRow({ id: 1, station: null, connectorKey: '', driver: null });
    expect(connectorSelect().disabled).toBe(true);
    expect(connectorSelect().textContent).toBe('reservations.selectStationFirst');
    expect(getMock).not.toHaveBeenCalled();
  });

  it('offers the active members of the fleet as drivers', async () => {
    renderRow({ id: 1, station: null, connectorKey: '', driver: null });
    await waitFor(() => {
      expect(membersMock).toHaveBeenCalled();
    });
    const url = membersMock.mock.calls[0]?.[0] ?? '';
    expect(url).toMatch(/^\/v1\/fleets\/flt_1\/drivers\?/);
    expect(url).toContain('active=true');
  });

  it('names the missing station after a submit, and only then', () => {
    renderRow({ id: 1, station: null, connectorKey: '', driver: null });
    expect(screen.queryByText('validation.selectRequired')).toBeNull();
    cleanup();
    renderRow({ id: 1, station: null, connectorKey: '', driver: null }, undefined, true);
    expect(screen.getByText('validation.selectRequired')).toBeTruthy();
  });

  it('shows loading while the connectors load', () => {
    getMock.mockReturnValue(new Promise(() => undefined));
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null });
    expect(connectorSelect().disabled).toBe(true);
    expect(connectorSelect().textContent).toBe('common.loading');
  });

  it('says after the submit that the connectors are still loading, until they are there', async () => {
    let loaded: (rows: unknown) => void = () => undefined;
    getMock.mockReturnValue(
      new Promise((resolve) => {
        loaded = resolve;
      }),
    );
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null }, undefined, true);
    expect(screen.getByText('reservations.connectorsNotLoaded')).toBeTruthy();
    loaded(EVSES);
    await waitFor(() => {
      expect(screen.queryByText('reservations.connectorsNotLoaded')).toBeNull();
    });
  });

  it('says that a station without connectors is reserved as a whole', async () => {
    getMock.mockResolvedValue([]);
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null });
    await waitFor(() => {
      expect(connectorSelect().textContent).toBe('reservations.wholeStation');
    });
    expect(screen.getByText('reservations.stationWithoutConnectors')).toBeTruthy();
  });

  it('shows an error with Retry when the connectors fail to load', async () => {
    getMock.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(EVSES);
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null });
    expect(await screen.findByText('common.loadError')).toBeTruthy();
    fireEvent.click(screen.getByText('common.retry'));
    await waitFor(() => {
      expect(connectorSelect().disabled).toBe(false);
    });
  });

  it.each(['Retry', 'choosing the station again'])(
    'says that it loads, never what is reserved, on %s after a failed load',
    async (way) => {
      let loaded: (rows: unknown) => void = () => undefined;
      getMock.mockRejectedValueOnce(new Error('boom')).mockReturnValueOnce(
        new Promise((resolve) => {
          loaded = resolve;
        }),
      );
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const row = (station: BulkReservationSlotState['station']): React.JSX.Element => (
        <QueryClientProvider client={queryClient}>
          <BulkReservationSlotRow
            fleetId="flt_1"
            slot={{ id: 1, station, connectorKey: '', driver: null }}
            onChange={() => undefined}
            onRemove={null}
          />
        </QueryClientProvider>
      );
      const { rerender } = render(row(STATION));
      const retry = await screen.findByText('common.retry');
      if (way === 'Retry') {
        fireEvent.click(retry);
      } else {
        rerender(row(null));
        rerender(row(STATION));
      }
      await waitFor(() => {
        expect(connectorSelect().textContent).toBe('common.loading');
      });
      expect(connectorSelect().disabled).toBe(true);
      expect(screen.queryByText('reservations.wholeStationNote')).toBeNull();
      loaded(EVSES);
      expect(await screen.findByText('reservations.wholeStationNote')).toBeTruthy();
      expect(connectorSelect().options).toHaveLength(3);
    },
  );

  it('hides every connector of an EVSE another row picked', async () => {
    // A reservation holds the EVSE, so its second connector is taken too.
    getMock.mockResolvedValue([
      {
        ...EVSES[0],
        connectors: [
          { connectorId: 1, connectorType: 'CCS2', maxPowerKw: null },
          { connectorId: 2, connectorType: 'NACS', maxPowerKw: null },
        ],
      },
      EVSES[1],
    ]);
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null }, new Set([1]));
    await waitFor(() => {
      expect(connectorSelect().disabled).toBe(false);
    });
    const values = [...connectorSelect().options].map((o) => o.value);
    expect(values).toEqual(['', '2-1']);
  });

  it('asks for a connector instead of offering the whole station beside another row of it', async () => {
    getMock.mockResolvedValue(EVSES);
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null }, new Set());
    expect(await screen.findByText('reservations.stationInOtherRow')).toBeTruthy();
    expect(connectorSelect().options[0]?.textContent).toBe('reservations.chooseConnector');
    expect(screen.queryByText('validation.selectRequired')).toBeNull();
    cleanup();
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null }, new Set(), true);
    expect(await screen.findByText('validation.selectRequired')).toBeTruthy();
    cleanup();
    renderRow({ id: 1, station: STATION, connectorKey: '2-1', driver: null }, new Set(), true);
    await waitFor(() => {
      expect(connectorSelect().disabled).toBe(false);
    });
    expect(screen.queryByText('validation.selectRequired')).toBeNull();
    expect(screen.queryByText('reservations.stationInOtherRow')).toBeNull();
  });

  it('leaves out connectors and EVSEs that are no longer in use', async () => {
    const retiredAt = '2026-01-01T00:00:00Z';
    getMock.mockResolvedValue([
      {
        ...EVSES[0],
        connectors: [
          { connectorId: 1, connectorType: 'CCS2', maxPowerKw: null, retiredAt },
          { connectorId: 2, connectorType: 'CCS2', maxPowerKw: null, retiredAt: null },
        ],
      },
      { ...EVSES[1], retiredAt },
    ]);
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null });
    await waitFor(() => {
      expect(connectorSelect().disabled).toBe(false);
    });
    expect([...connectorSelect().options].map((o) => o.value)).toEqual(['', '1-2']);
  });

  it('says when the other rows took every connector', async () => {
    getMock.mockResolvedValue(EVSES);
    renderRow({ id: 1, station: STATION, connectorKey: '', driver: null }, new Set([1, 2]));
    expect(await screen.findByText('reservations.connectorsTaken')).toBeTruthy();
  });
});
