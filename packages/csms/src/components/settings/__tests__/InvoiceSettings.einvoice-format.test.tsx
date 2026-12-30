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

function renderWith(settings: Record<string, unknown>, readOnly = false): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InvoiceSettings settings={settings} readOnly={readOnly} />
    </QueryClientProvider>,
  );
}

function field(): HTMLSelectElement {
  return screen.getByLabelText('settings.invoiceEInvoiceDefaultFormat');
}

describe('InvoiceSettings default e-invoice format (ED-1)', () => {
  it('offers None and every format EVtivity writes, None by default', () => {
    renderWith({});
    expect(field().value).toBe('');
    expect(Array.from(field().options).map((o) => o.value)).toEqual([
      '',
      'zugferd',
      'xrechnung_cii',
      'xrechnung_ubl',
      'peppol_bis',
      'pint_anz',
      'pint_sg',
      'jp_pint',
    ]);
    expect(screen.getByText('settings.invoiceEInvoiceDefaultFormatHelp')).toBeTruthy();
  });

  it('shows the stored format and saves a new one', async () => {
    renderWith({ 'invoice.einvoiceDefaultFormat': 'zugferd' });
    expect(field().value).toBe('zugferd');
    fireEvent.change(field(), { target: { value: 'xrechnung_ubl' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith('/v1/settings/invoice.einvoiceDefaultFormat', {
        value: 'xrechnung_ubl',
      });
    });
  });

  it('saves None as the empty value', async () => {
    renderWith({ 'invoice.einvoiceDefaultFormat': 'peppol_bis' });
    fireEvent.change(field(), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(put).toHaveBeenCalledWith('/v1/settings/invoice.einvoiceDefaultFormat', {
        value: '',
      });
    });
  });

  it('reads a value it does not know as None and is read-only for a restricted user', () => {
    renderWith({ 'invoice.einvoiceDefaultFormat': 'auto' }, true);
    expect(field().value).toBe('');
    expect(field().disabled).toBe(true);
  });
});
