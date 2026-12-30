// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}${JSON.stringify(opts)}`,
  }),
}));
vi.mock('@/lib/formatting', () => ({ uiLocale: () => 'en' }));

import { RulesChecklist } from '../RulesChecklist';
import { RulesProfileField } from '../RulesProfileField';
import { RecipientFieldsList } from '../RecipientFieldsList';

afterEach(cleanup);

const doc = (): InvoiceTemplateDocument => structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
const FACTS = { zeroRateTariffActive: false, currency: 'EUR' };

describe('RulesProfileField', () => {
  it('offers Automatic with the company country first, then every profile', () => {
    const onChange = vi.fn();
    render(<RulesProfileField document={doc()} companyCountry="DE" onChange={onChange} />);
    const select = screen.getByLabelText<HTMLSelectElement>('invoiceTemplates.rules.profile');
    const options = [...select.options].map((o) => o.value);
    expect(options).toEqual(['auto', 'eu', 'de', 'gb', 'au', 'ca', 'general']);
    expect(select.options[0]?.textContent).toBe(
      'invoiceTemplates.rules.profiles.auto{"country":"Germany"}',
    );
    fireEvent.change(select, { target: { value: 'gb' } });
    const next = onChange.mock.calls[0]?.[0] as InvoiceTemplateDocument;
    expect(next.rulesProfile).toBe('gb');
  });

  it('says when no company country is set', () => {
    render(<RulesProfileField document={doc()} companyCountry={null} onChange={vi.fn()} />);
    const select = screen.getByLabelText<HTMLSelectElement>('invoiceTemplates.rules.profile');
    expect(select.options[0]?.textContent).toBe('invoiceTemplates.rules.profiles.autoNone');
  });
});

describe('RulesChecklist', () => {
  it('lists every item of the resolved profile with its status, severity and source', () => {
    render(<RulesChecklist document={doc()} companyCountry="DE" facts={FACTS} />);
    expect(
      screen.getByText(
        'invoiceTemplates.rules.resolved{"profile":"invoiceTemplates.rules.profiles.de"}',
      ),
    ).toBeTruthy();
    const row = screen.getByTestId('rules-item-netPerRate');
    expect(within(row).getByText('invoiceTemplates.rules.items.netPerRate')).toBeTruthy();
    expect(within(row).getByText('invoiceTemplates.rules.status.shown')).toBeTruthy();
    expect(within(row).getByText('invoiceTemplates.rules.severity.refuse')).toBeTruthy();
    expect(
      within(row).getByText('invoiceTemplates.rules.source{"source":"§ 14 Abs. 4 Nr. 7 UStG"}'),
    ).toBeTruthy();
    expect(screen.getAllByTestId(/^rules-item-/)).toHaveLength(21);
  });

  it('shows a missing item live as the document changes', () => {
    const { rerender } = render(
      <RulesChecklist document={doc()} companyCountry="DE" facts={FACTS} />,
    );
    const hidden = doc();
    hidden.blocks = hidden.blocks.map((b) =>
      b.type === 'taxSummary' ? { ...b, visible: false } : b,
    );
    rerender(<RulesChecklist document={hidden} companyCountry="DE" facts={FACTS} />);
    const row = screen.getByTestId('rules-item-netPerRate');
    expect(within(row).getByText('invoiceTemplates.rules.status.missing')).toBeTruthy();
    expect(row.getAttribute('data-state')).toBe('problem');
  });

  it('names the condition of an item with its limit and marks fact items as checked at issue', () => {
    render(<RulesChecklist document={doc()} companyCountry="DE" facts={FACTS} />);
    const seller = screen.getByTestId('rules-item-sellerTaxId');
    expect(
      within(seller).getByText(/invoiceTemplates\.rules\.conditions\.businessFullInvoice/),
    ).toBeTruthy();
    expect(within(seller).getByText(/€250\.00/)).toBeTruthy();
    const note = screen.getByTestId('rules-item-exemptionNote');
    expect(within(note).getByText('invoiceTemplates.rules.status.conditional')).toBeTruthy();
  });

  it('takes the General profile without a company country and the chosen profile over it', () => {
    render(<RulesChecklist document={doc()} companyCountry={null} facts={FACTS} />);
    expect(screen.getAllByTestId(/^rules-item-/)).toHaveLength(6);
    cleanup();
    render(
      <RulesChecklist
        document={{ ...doc(), rulesProfile: 'au' }}
        companyCountry="DE"
        facts={FACTS}
      />,
    );
    expect(screen.getAllByTestId(/^rules-item-/)).toHaveLength(11);
    const title = screen.getByTestId('rules-item-taxInvoiceTitle');
    expect(within(title).getByText('invoiceTemplates.rules.severity.warn')).toBeTruthy();
    expect(within(title).getByText('invoiceTemplates.rules.status.missing')).toBeTruthy();
  });
});

describe('RecipientFieldsList', () => {
  it('says beside a hidden recipient VAT ID that reverse charge invoices need it', () => {
    const { rerender } = render(<RecipientFieldsList document={doc()} onChange={vi.fn()} />);
    expect(screen.queryByText('invoiceTemplates.rules.recipientTaxIdNote')).toBeNull();
    const hidden = doc();
    hidden.recipientFields = hidden.recipientFields.map((one) =>
      one.field === 'taxId' ? { ...one, visible: false } : one,
    );
    rerender(<RecipientFieldsList document={hidden} onChange={vi.fn()} />);
    expect(
      within(screen.getByTestId('invoice-recipient-field-taxId')).getByText(
        'invoiceTemplates.rules.recipientTaxIdNote',
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('invoice-recipient-field-email')).queryByText(
        'invoiceTemplates.rules.recipientTaxIdNote',
      ),
    ).toBeNull();
  });

  it('hides a recipient field, prints it and hides it again', () => {
    function Editor(): React.JSX.Element {
      const [document, setDocument] = useState(doc());
      return <RecipientFieldsList document={document} onChange={setDocument} />;
    }
    render(<Editor />);
    const row = within(screen.getByTestId('invoice-recipient-field-taxId'));
    const box = row.getByRole<HTMLInputElement>('checkbox');
    for (const printed of [false, true, false]) {
      fireEvent.click(box);
      expect(box.checked).toBe(printed);
      expect(box.disabled).toBe(false);
      expect(row.queryByText('invoiceTemplates.rules.recipientTaxIdNote') == null).toBe(printed);
    }
  });
});
