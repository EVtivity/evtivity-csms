// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ postMock: vi.fn(), fleetUser: false }));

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
  const mocked = { useIsFleetUser: () => h.fleetUser, useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { FLEET_CARD_IMPORT_MAX_ROWS } from '@evtivity/lib/fleet-card-import';
import { ApiError } from '@/lib/api';
import { FleetCardImportDialog } from '../FleetCardImportDialog';

function renderDialog(): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <FleetCardImportDialog fleetId="flt_1" open onOpenChange={() => undefined} />
    </QueryClientProvider>,
  );
  return queryClient;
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

describe('FleetCardImportDialog', () => {
  it('tells a fleet user to leave the member email column empty', () => {
    h.fleetUser = true;
    try {
      renderDialog();
      expect(screen.getByText('fleets.cards.import.columnsFleetUser')).toBeTruthy();
      expect(screen.queryByText('fleets.cards.import.columns')).toBeNull();
    } finally {
      h.fleetUser = false;
    }
  });

  it('sends the CSV text and lists what was added and refused', async () => {
    h.postMock.mockResolvedValue({
      created: 1,
      turnedOn: 2,
      refused: [{ row: 3, field: 'idToken', reason: 'duplicate' }],
    });
    renderDialog();
    pickFile(new File(['idToken\nCARD-1\nCARD-1\n'], 'cards.csv', { type: 'text/csv' }));
    expect(await screen.findByTestId('fleet-card-import-file')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'fleets.cards.import.submit' }));
    await waitFor(() => {
      expect(h.postMock).toHaveBeenCalledWith('/v1/fleets/flt_1/cards/import', {
        csv: 'idToken\nCARD-1\nCARD-1\n',
      });
    });
    expect(await screen.findByText('fleets.cards.import.created:1')).toBeTruthy();
    expect(screen.getByText('fleets.cards.import.turnedOn:2')).toBeTruthy();
    expect(screen.getByText('fleets.cards.import.refused:1')).toBeTruthy();
    expect(screen.getByTestId('fleet-card-import-refused').textContent).toContain(
      'fleets.cards.import.refusedRow',
    );
  });

  it('names the row a stray quote joined and sends nothing', async () => {
    renderDialog();
    pickFile(new File(['idToken,label\n"CARD-1,a\n"CARD-2",b'], 'cards.csv', { type: 'text/csv' }));
    fireEvent.click(await screen.findByRole('button', { name: 'fleets.cards.import.submit' }));
    expect(await screen.findByText('sites.importJoinedRow')).toBeTruthy();
    expect(h.postMock).not.toHaveBeenCalled();
  });

  it('says that a file has too many rows and sends nothing, and sends one with the most it takes', async () => {
    h.postMock.mockResolvedValue({ created: 2000, turnedOn: 0, refused: [] });
    renderDialog();
    const file = (rows: number): File =>
      new File([`idToken\n${'CARD\n'.repeat(rows)},\n`], 'cards.csv', { type: 'text/csv' });
    pickFile(file(FLEET_CARD_IMPORT_MAX_ROWS + 1));
    fireEvent.click(await screen.findByRole('button', { name: 'fleets.cards.import.submit' }));
    expect(await screen.findByText('validation.tooManyRows')).toBeTruthy();
    expect(h.postMock).not.toHaveBeenCalled();
    pickFile(file(FLEET_CARD_IMPORT_MAX_ROWS));
    fireEvent.click(screen.getByRole('button', { name: 'fleets.cards.import.submit' }));
    expect(await screen.findByTestId('fleet-card-import-result')).toBeTruthy();
    expect(screen.queryByText('validation.tooManyRows')).toBeNull();
  });

  it('refuses a file over 512 KB and asks for a file before sending', async () => {
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'fleets.cards.import.submit' }));
    expect(await screen.findByText('fleets.cards.import.chooseFirst')).toBeTruthy();
    pickFile(new File(['x'.repeat(512 * 1024 + 1)], 'big.csv', { type: 'text/csv' }));
    expect(await screen.findByText('fleets.cards.import.tooLarge')).toBeTruthy();
    expect(h.postMock).not.toHaveBeenCalled();
  });

  it('never says that an import failed whose answer was lost, and reads the list again', async () => {
    const readAgain = vi.spyOn(renderDialog(), 'invalidateQueries');
    pickFile(new File(['idToken\nCARD-1\n'], 'cards.csv', { type: 'text/csv' }));
    await screen.findByTestId('fleet-card-import-file');
    const send = (): void => {
      fireEvent.click(screen.getByRole('button', { name: 'fleets.cards.import.submit' }));
    };
    for (const lost of [new ApiError(504, null), new TypeError('Failed to fetch')]) {
      readAgain.mockClear();
      h.postMock.mockRejectedValueOnce(lost);
      send();
      await waitFor(() => {
        expect(readAgain).toHaveBeenCalledWith({ queryKey: ['fleets', 'flt_1', 'cards'] });
      });
      expect(await screen.findByText('common.importUnknown')).toBeTruthy();
      expect(screen.queryByText('fleets.cards.import.failed')).toBeNull();
    }
    // The file is still chosen: the same import can be sent again. A refusal says its reason.
    readAgain.mockClear();
    h.postMock.mockRejectedValueOnce(new ApiError(409, null));
    send();
    expect(await screen.findByText('fleets.cards.import.failed')).toBeTruthy();
    expect(screen.queryByText('common.importUnknown')).toBeNull();
    expect(readAgain).not.toHaveBeenCalled();
  });
});
