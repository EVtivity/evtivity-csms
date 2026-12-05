// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, patchMock } = vi.hoisted(() => ({ getMock: vi.fn(), patchMock: vi.fn() }));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return {
    api: { get: getMock, patch: patchMock },
    ApiError,
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string } | null)?.code ?? null) : null,
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

import { AccountEInvoice } from '../account/AccountEInvoice';
import { ApiError } from '@/lib/api';

function renderSection(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AccountEInvoice />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AccountEInvoice', () => {
  it('shows the stored choice and saves an opt-in', async () => {
    getMock.mockResolvedValue({ einvoiceOptIn: false });
    patchMock.mockResolvedValueOnce({ einvoiceOptIn: true });
    renderSection();
    const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'einvoice.optIn' });
    await waitFor(() => {
      expect(box.disabled).toBe(false);
    });
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/portal/driver/einvoice', {
        einvoiceOptIn: true,
      });
    });
    expect(await screen.findByText('einvoice.updated')).toBeTruthy();
  });

  it('shows the error of a failed save and keeps the stored choice', async () => {
    getMock.mockResolvedValue({ einvoiceOptIn: true });
    patchMock.mockRejectedValueOnce(new ApiError(404, { code: 'DRIVER_NOT_FOUND' }));
    renderSection();
    const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'einvoice.optIn' });
    await waitFor(() => {
      expect(box.checked).toBe(true);
    });
    fireEvent.click(box);
    expect(await screen.findByText('einvoice.updateFailed')).toBeTruthy();
    expect(box.checked).toBe(true);
  });
});
