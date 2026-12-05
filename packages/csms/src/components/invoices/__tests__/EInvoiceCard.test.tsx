// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
        einvoice={{ format: 'xrechnung_ubl', status: 'ready', reason: 'mandate' }}
      />,
    );
    expect(screen.getByText('invoices.einvoice.ready')).toBeTruthy();
    expect(screen.getByText('invoices.einvoice.reasons.mandate')).toBeTruthy();
    expect(screen.getByText('invoices.einvoice.deliveryNote')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'invoices.einvoice.download' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/v1/invoices/inv_1/einvoice?format=xrechnung_ubl'),
        { credentials: 'include' },
      );
    });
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

  it('offers another format for an invoice without one and shows a refusal', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: 'Seller country missing', code: 'EINVOICE_DATA_INCOMPLETE' }),
        {
          status: 422,
        },
      ),
    );
    render(<EInvoiceCard invoice={invoice} einvoice={null} />);
    expect(screen.getByText('invoices.einvoice.none')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('invoices.einvoice.downloadAs'), {
      target: { value: 'xrechnung_cii' },
    });
    fireEvent.click(screen.getByRole('button', { name: /invoices.einvoice.downloadAs: / }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('format=xrechnung_cii'),
        expect.anything(),
      );
    });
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
