// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string }) =>
      opts?.name != null ? `${key}:${opts.name}` : key,
  }),
}));

import { PageNumberField } from '../PageNumberField';
import { SellerFieldsList } from '../SellerFieldsList';
import { RecipientFieldsList } from '../RecipientFieldsList';

afterEach(cleanup);

const doc = (): InvoiceTemplateDocument => structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);

function changed(onChange: ReturnType<typeof vi.fn>): InvoiceTemplateDocument {
  return onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
}

describe('PageNumberField', () => {
  it('offers the four corners, top right checked, and picks another', () => {
    const onChange = vi.fn();
    render(<PageNumberField document={doc()} onChange={onChange} />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(4);
    expect(screen.getByLabelText('invoiceTemplates.pageNumberPositions.topRight')).toHaveProperty(
      'checked',
      true,
    );
    fireEvent.click(screen.getByLabelText('invoiceTemplates.pageNumberPositions.bottomLeft'));
    expect(changed(onChange).pageNumber).toEqual({ position: 'bottomLeft' });
  });

  it('is disabled while the editor is read-only', () => {
    render(<PageNumberField document={doc()} onChange={vi.fn()} disabled />);
    for (const radio of screen.getAllByRole('radio'))
      expect(radio).toHaveProperty('disabled', true);
  });
});

describe('SellerFieldsList', () => {
  it('hides a field', () => {
    const onChange = vi.fn();
    render(<SellerFieldsList document={doc()} onChange={onChange} />);
    const row = screen.getByTestId('invoice-seller-field-vatId');
    fireEvent.click(within(row).getByRole('checkbox'));
    expect(changed(onChange).sellerFields.find((f) => f.field === 'vatId')?.visible).toBe(false);
  });

  it('moves a field to the footer', () => {
    const onChange = vi.fn();
    render(<SellerFieldsList document={doc()} onChange={onChange} />);
    const row = screen.getByTestId('invoice-seller-field-phone');
    fireEvent.change(
      within(row).getByLabelText(
        'invoiceTemplates.sellerFieldPlacement:invoiceTemplates.sellerFields.phone',
      ),
      { target: { value: 'footer' } },
    );
    expect(changed(onChange).sellerFields.find((f) => f.field === 'phone')?.placement).toBe(
      'footer',
    );
  });

  it('moves a field up, never past the start', () => {
    const onChange = vi.fn();
    render(<SellerFieldsList document={doc()} onChange={onChange} />);
    const email = screen.getByTestId('invoice-seller-field-email');
    fireEvent.click(within(email).getByRole('button', { name: 'invoiceTemplates.moveUp' }));
    expect(changed(onChange).sellerFields.map((f) => f.field)).toEqual([
      'address',
      'vatId',
      'taxNumber',
      'email',
      'registrationNumber',
      'phone',
    ]);
    const first = screen.getByTestId('invoice-seller-field-address');
    expect(within(first).getByRole('button', { name: 'invoiceTemplates.moveUp' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});

describe('RecipientFieldsList', () => {
  it('hides a field and moves another down', () => {
    const onChange = vi.fn();
    render(<RecipientFieldsList document={doc()} onChange={onChange} />);
    fireEvent.click(
      within(screen.getByTestId('invoice-recipient-field-email')).getByRole('checkbox'),
    );
    expect(changed(onChange).recipientFields.find((f) => f.field === 'email')?.visible).toBe(false);
    const country = screen.getByTestId('invoice-recipient-field-country');
    fireEvent.click(within(country).getByRole('button', { name: 'invoiceTemplates.moveDown' }));
    const next = onChange.mock.calls[1]?.[0] as InvoiceTemplateDocument;
    expect(next.recipientFields.map((f) => f.field).slice(3, 5)).toEqual(['email', 'country']);
    const last = screen.getByTestId('invoice-recipient-field-viaFleet');
    expect(within(last).getByRole('button', { name: 'invoiceTemplates.moveDown' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});
