// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const toastMock = vi.hoisted(() => vi.fn());
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { EInvoiceCard } from '../EInvoiceCard';

const invoice = { id: 'inv_1', invoiceNumber: 'INV-1', status: 'issued' };
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('EInvoiceCard', () => {
  it('shows a ready e-invoice with its reason and downloads its format', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('<Invoice/>', {
        headers: { 'content-disposition': 'attachment; filename="INV-1-xrechnung-ubl.xml"' },
      }),
    );
    render(
      <EInvoiceCard
        invoice={invoice}
        einvoice={{ format: 'xrechnung_ubl', status: 'ready', reason: 'default' }}
      />,
    );
    expect(screen.getByText('invoices.einvoice.ready')).toBeTruthy();
    expect(screen.getByText('invoices.einvoice.reasons.default')).toBeTruthy();
    expect(screen.getByText('invoices.einvoice.deliveryNote')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'invoices.einvoice.download' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/v1\/invoices\/inv_1\/einvoice$/),
        expect.objectContaining({ credentials: 'include' }),
      );
    });
  });

  it('keeps the reason of an invoice issued by an earlier build', () => {
    render(
      <EInvoiceCard
        invoice={invoice}
        einvoice={{ format: 'zugferd', status: 'ready', reason: 'mandate' }}
      />,
    );
    expect(screen.getByText('invoices.einvoice.reasons.mandate')).toBeTruthy();
  });

  it('says a missing e-invoice is retried', () => {
    render(
      <EInvoiceCard
        invoice={invoice}
        einvoice={{ format: 'zugferd', status: 'missing', reason: 'choice' }}
      />,
    );
    expect(screen.getByText('invoices.einvoice.missing')).toBeTruthy();
    expect(screen.getByText('invoices.einvoice.missingHelp')).toBeTruthy();
  });

  it('offers no download and no other format for an invoice without one (ED-2)', () => {
    render(<EInvoiceCard invoice={invoice} einvoice={null} />);
    expect(screen.getByText('invoices.einvoice.none')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('invoices.einvoice.downloadAs')).toBeNull();
  });

  it('says why the default format did not apply (browser test 2026-12-24, E6)', () => {
    const { rerender } = render(
      <EInvoiceCard invoice={invoice} einvoice={null} notApplicable="buyer_country" />,
    );
    expect(screen.getByText('invoices.einvoice.notApplicable.buyer_country')).toBeTruthy();
    expect(screen.queryByText('invoices.einvoice.none')).toBeNull();
    rerender(<EInvoiceCard invoice={invoice} einvoice={null} creditedInvoiceNumber="INV-1" />);
    expect(screen.getByText('invoices.einvoice.noneCreditNote')).toBeTruthy();
  });

  it('shows a refused download', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: 'Seller country missing', code: 'EINVOICE_DATA_INCOMPLETE' }),
        { status: 422 },
      ),
    );
    render(
      <EInvoiceCard
        invoice={invoice}
        einvoice={{ format: 'zugferd', status: 'missing', reason: 'default' }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'invoices.einvoice.download' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        // The test i18n has no catalog, so the helper falls back to the API text.
        expect.objectContaining({ variant: 'destructive', title: 'Seller country missing' }),
      );
    });
  });

  it('renders nothing for a draft', () => {
    const { container } = render(
      <EInvoiceCard invoice={{ ...invoice, status: 'draft' }} einvoice={null} />,
    );
    expect(container.innerHTML).toBe('');
  });
});
