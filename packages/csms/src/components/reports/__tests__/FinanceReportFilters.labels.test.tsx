// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { getReportLabels } from '@evtivity/lib/report-labels';
import en from '../../../i18n/locales/en.json';
import de from '../../../i18n/locales/de.json';
import es from '../../../i18n/locales/es.json';
import zh from '../../../i18n/locales/zh.json';
import zhTW from '../../../i18n/locales/zh-TW.json';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { FinanceReportFilters, FINANCE_FILTER_OPTIONS } from '../FinanceReportFilters';
import { paymentMethodLabel } from '@/components/invoices/payment-labels';

const echo = ((key: string) => key) as unknown as TFunction;

function optionTexts(id: string): string[] {
  const select = document.getElementById(id);
  if (select == null) throw new Error(`no select ${id}`);
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent);
}

afterEach(cleanup);

describe('finance report filter labels', () => {
  it('reads the payment method keys of the finance pages', () => {
    render(
      <FinanceReportFilters
        idPrefix="f"
        typeFilters={['paymentMethod', 'status']}
        values={{}}
        onChange={() => {}}
      />,
    );
    const methods = optionTexts('f-paymentMethod').slice(1);
    expect(methods).toEqual(
      FINANCE_FILTER_OPTIONS.paymentMethod.map((method) => paymentMethodLabel(echo, method)),
    );
    expect(methods).toContain('finance.paymentMethods.card_external');
  });

  it('reads the invoice status keys of the invoice pages', () => {
    render(
      <FinanceReportFilters
        idPrefix="g"
        typeFilters={['status']}
        values={{}}
        onChange={() => {}}
      />,
    );
    expect(optionTexts('g-status').slice(1)).toEqual(
      FINANCE_FILTER_OPTIONS.status.map((status) => `invoices.status.${status}`),
    );
    expect(screen.getByText('invoices.status.void')).toBeDefined();
    expect(screen.getByText('invoices.status.credited')).toBeDefined();
  });
});

type Locale = Record<string, unknown> & {
  invoices: { status: Record<string, string> };
  finance: { paymentMethods: Record<string, string> };
  reports: { finance: Record<string, unknown> };
};

const LOCALES: [string, Locale][] = [
  ['en', en],
  ['de', de],
  ['es', es],
  ['zh', zh],
  ['zh-TW', zhTW],
];

describe.each(LOCALES)('one label per meaning in %s', (lang, csms) => {
  it('keeps no separate report filter labels for statuses and payment methods', () => {
    expect(csms.reports.finance['statuses']).toBeUndefined();
    expect(csms.reports.finance['paymentMethods']).toBeUndefined();
  });

  it('generated reports name statuses and payment methods as the finance pages do', () => {
    const report = getReportLabels(lang);
    // "Issued, Paid or Credited" is a choice of the list filter, never the status of an invoice.
    const { finalized } = csms.invoices.status;
    expect({ ...report.finance.statuses, finalized }).toEqual(csms.invoices.status);
    expect(report.finance.methods).toEqual(csms.finance.paymentMethods);
  });
});
