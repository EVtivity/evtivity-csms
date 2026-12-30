// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { patchMock } = vi.hoisted(() => ({ patchMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }),
}));

vi.mock('@/lib/api', () => ({ api: { patch: patchMock } }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useAuth: (select: (s: Record<string, unknown>) => unknown) => select({ user: null }),
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/tabs', () => ({
  TabsContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../driver/DriverPortalAccessCard', () => ({ DriverPortalAccessCard: () => null }));

import { DriverDetailsTab } from '../driver/DriverDetailsTab';

const REVOKED = [
  { id: 'dtk_1', idToken: 'RFID-1', tokenType: 'ISO14443', label: 'Blue RFID card' },
  { id: 'dtk_2', idToken: 'RFID-2', tokenType: 'ISO14443', label: null },
];

function renderTab(
  language = 'de',
  distanceUnit = 'miles',
  over: { isActive?: boolean; tokensRevokedWithDriver?: typeof REVOKED } = {},
): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <DriverDetailsTab
        driver={{
          id: 'drv_1',
          firstName: 'Jane',
          lastName: 'Doe',
          email: 'jane@example.com',
          phone: null,
          language,
          distanceUnit,
          timezone: 'Europe/Berlin',
          isActive: true,
          ...over,
          createdAt: '2026-10-01T00:00:00Z',
          updatedAt: '2026-10-01T00:00:00Z',
        }}
        timezone="UTC"
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  patchMock.mockReset();
});

describe('DriverDetailsTab', () => {
  it('shows the driver language by its name', () => {
    renderTab('zh-TW');
    expect(screen.getByText('drivers.language')).toBeTruthy();
    expect(screen.getByText('繁體中文')).toBeTruthy();
  });

  it('edits the language and sends it with the update', async () => {
    patchMock.mockResolvedValue({});
    renderTab('de');

    fireEvent.click(screen.getByRole('button', { name: /common\.edit/ }));
    const select = screen.getByLabelText<HTMLSelectElement>('drivers.language');
    expect(select.value).toBe('de');
    fireEvent.change(select, { target: { value: 'zh' } });
    fireEvent.submit(select.closest('form') as HTMLFormElement);

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/drivers/drv_1',
        expect.objectContaining({ language: 'zh' }),
      );
    });
  });

  it('shows the distance unit, edits it and sends it with the update', async () => {
    patchMock.mockResolvedValue({});
    renderTab('en', 'km');
    expect(screen.getByText('drivers.distanceUnit')).toBeTruthy();
    expect(screen.getByText('drivers.distanceUnitKm')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /common\.edit/ }));
    const select = screen.getByLabelText<HTMLSelectElement>('drivers.distanceUnit');
    expect(select.value).toBe('km');
    fireEvent.change(select, { target: { value: 'miles' } });
    fireEvent.submit(select.closest('form') as HTMLFormElement);

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/drivers/drv_1',
        expect.objectContaining({ distanceUnit: 'miles' }),
      );
    });
  });

  it('shows the timezone, edits it and sends it with the update', async () => {
    patchMock.mockResolvedValue({});
    renderTab('en', 'km');
    expect(screen.getByText('drivers.timezone')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /common\.edit/ }));
    const select = screen.getByLabelText<HTMLSelectElement>('drivers.timezone');
    expect(select.value).toBe('Europe/Berlin');
    fireEvent.change(select, { target: { value: 'Asia/Seoul' } });
    fireEvent.submit(select.closest('form') as HTMLFormElement);

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/drivers/drv_1',
        expect.objectContaining({ timezone: 'Asia/Seoul' }),
      );
    });
  });

  it('offers each token revoked with the driver by name when making the driver active again', async () => {
    patchMock.mockResolvedValue({});
    renderTab('en', 'km', { isActive: false, tokensRevokedWithDriver: REVOKED });
    fireEvent.click(screen.getByRole('button', { name: /common\.edit/ }));
    expect(screen.queryByText('drivers.reactivateTokens')).toBeNull();
    const active = screen.getByLabelText<HTMLInputElement>('common.active');
    fireEvent.click(active);
    const blue = screen.getByLabelText<HTMLInputElement>('Blue RFID card, RFID-1 (ISO14443)');
    const plain = screen.getByLabelText<HTMLInputElement>('RFID-2 (ISO14443)');
    // None comes back unless somebody chooses it.
    expect([blue.checked, plain.checked]).toEqual([false, false]);
    fireEvent.click(blue);
    fireEvent.submit(active.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/drivers/drv_1',
        expect.objectContaining({ isActive: true, reactivateTokenIds: ['dtk_1'] }),
      );
    });
  });

  it('makes the driver active without any token when none is chosen', async () => {
    patchMock.mockResolvedValue({});
    renderTab('en', 'km', { isActive: false, tokensRevokedWithDriver: REVOKED });
    fireEvent.click(screen.getByRole('button', { name: /common\.edit/ }));
    const active = screen.getByLabelText<HTMLInputElement>('common.active');
    fireEvent.click(active);
    fireEvent.submit(active.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/drivers/drv_1',
        expect.objectContaining({ isActive: true }),
      );
    });
    const body = patchMock.mock.calls[0]?.[1] as { reactivateTokenIds?: string[] };
    expect(body.reactivateTokenIds ?? []).toEqual([]);
  });

  it('never brings tokens back by an edit of an active driver', async () => {
    patchMock.mockResolvedValue({});
    renderTab('en', 'km', { tokensRevokedWithDriver: REVOKED });
    fireEvent.click(screen.getByRole('button', { name: /common\.edit/ }));
    const offer = screen.getByLabelText<HTMLInputElement>('RFID-2 (ISO14443)');
    expect(offer.checked).toBe(false);
    fireEvent.submit(offer.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalled();
    });
    expect(patchMock.mock.calls[0]?.[1]).not.toHaveProperty('reactivateTokenIds');
  });
});
