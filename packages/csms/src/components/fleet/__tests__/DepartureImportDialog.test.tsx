// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && 'count' in opts ? `${key}:${String(opts['count'])}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { post: h.postMock },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { DEPARTURE_IMPORT_MAX_ROWS } from '@evtivity/lib/departure-import';
import { DepartureImportDialog } from '../DepartureImportDialog';

function renderDialog(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <DepartureImportDialog fleetId="flt_1" open onOpenChange={() => undefined} />
    </QueryClientProvider>,
  );
}

function pickFile(file: File): void {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input == null) throw new Error('no file input');
  fireEvent.change(input, { target: { files: [file] } });
}

afterEach(() => {
  cleanup();
  h.postMock.mockReset();
});

describe('DepartureImportDialog', () => {
  it('says that a file has too many rows and sends nothing, and sends one with the most it takes', async () => {
    h.postMock.mockResolvedValue({ created: 2000, updated: 0, unchanged: 0, refused: [] });
    renderDialog();
    const file = (rows: number): File =>
      new File(
        [
          `vehicle,site,departure,energy_kwh\n${'BUS,North,2026-11-03 05:30,10\n'.repeat(rows)},,,\n`,
        ],
        'departures.csv',
        { type: 'text/csv' },
      );
    pickFile(file(DEPARTURE_IMPORT_MAX_ROWS + 1));
    fireEvent.click(await screen.findByRole('button', { name: 'fleets.departures.importCsv' }));
    expect(await screen.findByText('validation.tooManyRows')).toBeTruthy();
    expect(h.postMock).not.toHaveBeenCalled();
    pickFile(file(DEPARTURE_IMPORT_MAX_ROWS));
    fireEvent.click(screen.getByRole('button', { name: 'fleets.departures.importCsv' }));
    expect(await screen.findByTestId('departure-import-result')).toBeTruthy();
    expect(screen.queryByText('validation.tooManyRows')).toBeNull();
  });
});
