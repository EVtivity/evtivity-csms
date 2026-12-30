// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';

/** One entry for each time a row of the form rendered: the id of its station field. */
const rowRenders: string[] = [];

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  api: {
    get: (url: string): Promise<unknown> =>
      Promise.resolve(
        url.startsWith('/v1/portal/features')
          ? { reservationMaxHours: 0 }
          : url.endsWith('/connectors')
            ? []
            : { data: [], total: 0 },
      ),
  },
}));
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({ flags: { reservationEnabled: true } }),
}));
vi.mock('@/components/fleet/FleetMemberCombobox', () => ({ FleetMemberCombobox: () => null }));
vi.mock('@/components/station-combobox', () => ({
  StationCombobox: ({
    id,
    value,
    onSelect,
  }: {
    id: string;
    value: { stationId: string } | null;
    onSelect: (station: { id: string; stationId: string }) => void;
  }) => {
    rowRenders.push(id);
    return (
      <button
        type="button"
        data-testid="station"
        onClick={() => {
          const n = String(rowRenders.length);
          onSelect({ id: `sta_${n}`, stationId: `CS-${n}` });
        }}
      >
        {value?.stationId ?? 'none'}
      </button>
    );
  },
}));

import { FleetReservationsTab } from '../fleet/FleetReservationsTab';

async function openForm(rows: number): Promise<HTMLElement> {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BrowserRouter>
        <FleetReservationsTab fleetId="flt_1" />
      </BrowserRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('fleets.newBulkReservation'));
  const dialog = await screen.findByRole('dialog');
  for (let i = 1; i < rows; i += 1) addRow(dialog);
  expect(stations()).toHaveLength(rows);
  return dialog;
}

function addRow(dialog: HTMLElement): void {
  fireEvent.click(within(dialog).getByText('fleets.addStation'));
}

function stations(): string[] {
  return screen.getAllByTestId('station').map((field) => field.textContent);
}

beforeEach(() => {
  rowRenders.length = 0;
  useAuth.setState({ permissions: ['reservations:read', 'reservations:write'] });
});

afterEach(() => {
  cleanup();
});

describe('the rows of a bulk reservation', () => {
  it('renders only the new row on Add Station, and only the changed row on a choice', async () => {
    const dialog = await openForm(20);

    rowRenders.length = 0;
    addRow(dialog);
    expect(rowRenders).toHaveLength(1);

    rowRenders.length = 0;
    fireEvent.click(screen.getAllByTestId('station')[4] as HTMLElement);
    expect(new Set(rowRenders).size).toBe(1);
    expect(stations().filter((name) => name !== 'none')).toHaveLength(1);
  });

  it('keeps every other row as it is when a row is removed', async () => {
    const dialog = await openForm(3);
    for (const field of screen.getAllByTestId('station')) fireEvent.click(field);
    const [, second, third] = stations();
    const fields = screen.getAllByTestId('station');

    fireEvent.click(
      within(dialog).getAllByLabelText('reservations.removeSlotStation')[0] as HTMLElement,
    );

    expect(stations()).toEqual([second, third]);
    // The same fields, not the first two with other values: typed text stays in its own row.
    expect(screen.getAllByTestId('station')).toEqual([fields[1], fields[2]]);
    expect(screen.getAllByTestId('station')[0]).toBe(fields[1]);
  });
});
