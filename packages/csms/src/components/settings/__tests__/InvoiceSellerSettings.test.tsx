// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { put, canWrite, previewAllowed } = vi.hoisted(() => ({
  previewAllowed: { value: false },
  put: vi.fn(() => Promise.resolve({})),
  canWrite: { value: true },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', () => ({
  api: { get: () => Promise.resolve(undefined), put },
  ApiError: class extends Error {},
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasCompanyWidePermission: () => canWrite.value,
    useHasAllSiteAccess: () => true,
    // The invoice preview button: shown only with settings.invoiceTemplates:read.
    useHasPermission: (perm: string) =>
      perm === 'settings.invoiceTemplates:read' ? previewAllowed.value : false,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { InvoiceSellerSettings } from '../InvoiceSellerSettings';

beforeEach(() => {
  canWrite.value = true;
  put.mockClear();
});

afterEach(() => {
  cleanup();
});

function renderWith(settings: Record<string, unknown> | undefined): void {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <InvoiceSellerSettings settings={settings} />
    </QueryClientProvider>,
  );
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: /save/i }));
}

describe('InvoiceSellerSettings', () => {
  it('shows the stored seller details', () => {
    renderWith({
      'company.vatId': 'DE123456789',
      'company.taxNumber': '12/345/67890',
      'company.registrationNumber': 'HRB 12345',
      'company.invoiceEmail': 'billing@acme.example',
      'company.invoicePhone': '+49 30 1234567',
    });
    expect(screen.getByLabelText('settings.invoiceSellerVatId')).toHaveProperty(
      'value',
      'DE123456789',
    );
    expect(screen.getByLabelText('settings.invoiceSellerTaxNumber')).toHaveProperty(
      'value',
      '12/345/67890',
    );
    expect(screen.getByLabelText('settings.invoiceSellerRegistrationNumber')).toHaveProperty(
      'value',
      'HRB 12345',
    );
    expect(screen.getByLabelText('settings.invoiceSellerEmail')).toHaveProperty(
      'value',
      'billing@acme.example',
    );
    expect(screen.getByLabelText('settings.invoiceSellerPhone')).toHaveProperty(
      'value',
      '+49 30 1234567',
    );
  });

  it('shows a label input beside the VAT ID and the tax number, and no old tax ID label', () => {
    renderWith({ 'company.vatIdLabel': 'USt-IdNr.', 'company.taxNumberLabel': 'EIN' });
    expect(screen.getByLabelText('settings.invoiceSellerVatId')).toBeTruthy();
    expect(screen.getByLabelText('settings.invoiceSellerTaxNumber')).toBeTruthy();
    expect(screen.getByLabelText('settings.invoiceSellerVatIdLabel')).toHaveProperty(
      'value',
      'USt-IdNr.',
    );
    expect(screen.getByLabelText('settings.invoiceSellerTaxNumberLabel')).toHaveProperty(
      'value',
      'EIN',
    );
    expect(screen.getByText('settings.invoiceSellerVatIdLabelHelp')).toBeTruthy();
    expect(screen.getByText('settings.invoiceSellerTaxNumberLabelHelp')).toBeTruthy();
    const ids = screen.getAllByRole('textbox').map((el) => el.id);
    expect(ids).toEqual([
      'invoice-seller-vat-id',
      'invoice-seller-vat-id-label',
      'invoice-seller-tax-number',
      'invoice-seller-tax-number-label',
      'invoice-seller-registration-number',
      'invoice-seller-email',
      'invoice-seller-phone',
      'invoice-seller-einvoice-endpoint-scheme',
      'invoice-seller-einvoice-endpoint-id',
    ]);
    expect(screen.queryByText(/TaxIdLabel/)).toBeNull();
  });

  it('saves the labels trimmed and refuses a label over 40 characters', async () => {
    renderWith({});
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerTaxNumberLabel'), {
      target: { value: 'x'.repeat(41) },
    });
    save();
    expect(await screen.findByText('settings.invoiceSellerInvalid')).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerTaxNumberLabel'), {
      target: { value: '  EIN ' },
    });
    save();
    await waitFor(() => {
      expect(put).toHaveBeenCalledTimes(1);
    });
    expect(put).toHaveBeenCalledWith('/v1/settings/company.taxNumberLabel', { value: 'EIN' });
  });

  it('saves the changed fields normalized, and no other', async () => {
    renderWith({});
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerVatId'), {
      target: { value: ' de 123 456 789 ' },
    });
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerTaxNumber'), {
      target: { value: ' 12/345/67890 ' },
    });
    save();
    await waitFor(() => {
      expect(put).toHaveBeenCalledTimes(2);
    });
    expect(put).toHaveBeenCalledWith('/v1/settings/company.vatId', { value: 'DE123456789' });
    expect(put).toHaveBeenCalledWith('/v1/settings/company.taxNumber', { value: '12/345/67890' });
    expect(await screen.findByText('settings.invoiceSellerSaved')).toBeTruthy();
  });

  it('refuses an e-invoice endpoint scheme that is not four digits', async () => {
    renderWith({});
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerEndpointScheme'), {
      target: { value: 'EM' },
    });
    save();
    expect(await screen.findByText('settings.invoiceSellerEndpointSchemeInvalid')).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerEndpointScheme'), {
      target: { value: '9930' },
    });
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerEndpointId'), {
      target: { value: ' DE123456789 ' },
    });
    save();
    await waitFor(() => {
      expect(put).toHaveBeenCalledTimes(1);
    });
    expect(put).toHaveBeenCalledWith('/v1/settings/einvoice-endpoint', {
      scheme: '9930',
      id: 'DE123456789',
    });
  });

  it.each([
    ['settings.invoiceSellerEndpointScheme', '9930', 'invoice-seller-einvoice-endpoint-id'],
    ['settings.invoiceSellerEndpointId', 'DE1', 'invoice-seller-einvoice-endpoint-scheme'],
  ])('refuses %s without the other half, at the empty field', async (label, value, emptyId) => {
    renderWith({});
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    save();
    expect(await screen.findByText('settings.invoiceSellerEndpointPairMissing')).toBeTruthy();
    expect(document.getElementById(emptyId)?.getAttribute('aria-invalid')).toBe('true');
    expect(put).not.toHaveBeenCalled();
  });

  it('clears both halves of the e-invoice endpoint together', async () => {
    renderWith({
      'company.einvoiceEndpointScheme': '9930',
      'company.einvoiceEndpointId': 'DE1',
    });
    for (const label of [
      'settings.invoiceSellerEndpointScheme',
      'settings.invoiceSellerEndpointId',
    ]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: '' } });
    }
    save();
    await waitFor(() => {
      expect(put).toHaveBeenCalledTimes(1);
    });
    expect(put).toHaveBeenCalledWith('/v1/settings/einvoice-endpoint', { scheme: '', id: '' });
  });

  it('refuses an invalid email and saves nothing', async () => {
    renderWith({});
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerEmail'), {
      target: { value: 'billing' },
    });
    save();
    expect(await screen.findByText('settings.invoiceSellerEmailInvalid')).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  });

  it('refuses a VAT ID without a country prefix and saves nothing', async () => {
    renderWith({});
    fireEvent.change(screen.getByLabelText('settings.invoiceSellerVatId'), {
      target: { value: '123456789' },
    });
    save();
    expect(await screen.findByText('settings.invoiceSellerVatIdInvalid')).toBeTruthy();
    expect(put).not.toHaveBeenCalled();
  });

  it('disables the fields and hides Save without company-wide write access', () => {
    canWrite.value = false;
    renderWith({ 'company.vatId': 'DE123456789' });
    expect(screen.getByLabelText('settings.invoiceSellerVatId')).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });
});

describe('InvoiceSellerSettings compliance notice', () => {
  it('names the missing address and tax ID, and hides once both are set', () => {
    renderWith({ 'company.name': 'Acme' });
    expect(screen.getByText('invoices.compliance.problems.seller_address_missing')).toBeTruthy();
    expect(screen.getByText('invoices.compliance.problems.seller_tax_id_missing')).toBeTruthy();
  });

  it('shows no notice for complete seller details', () => {
    renderWith({
      'company.name': 'Acme',
      'company.street': 'Main 1',
      'company.city': 'Berlin',
      'company.taxNumber': '12/345/67890',
    });
    expect(screen.queryByTestId('invoice-compliance-notice')).toBeNull();
  });
});
