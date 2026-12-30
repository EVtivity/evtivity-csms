// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { put } = vi.hoisted(() => ({ put: vi.fn(() => Promise.resolve({})) }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: () => Promise.resolve(undefined), put },
  ApiError: class extends Error {},
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => false,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { InvoiceSettings } from '../InvoiceSettings';

afterEach(() => {
  cleanup();
  put.mockClear();
});

function renderWith(settings: Record<string, unknown>): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InvoiceSettings settings={settings} />
    </QueryClientProvider>,
  );
}

describe('InvoiceSettings attach PDF', () => {
  it('shows the stored setting and saves it turned on', async () => {
    renderWith({ 'invoice.attachPdfToDriverEmail': false });
    const toggle = screen.getByRole('switch', { name: 'settings.invoiceAttachPdf' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith('/v1/settings/invoice.attachPdfToDriverEmail', {
        value: true,
      });
    });
  });

  it('asks before turning it off', () => {
    renderWith({ 'invoice.attachPdfToDriverEmail': true });
    fireEvent.click(screen.getByRole('switch', { name: 'settings.invoiceAttachPdf' }));
    expect(screen.getByText('common.toggleOff.title')).toBeTruthy();
  });
});
