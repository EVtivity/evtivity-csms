// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { RECEIVED_PAYMENT_METHODS } from '@evtivity/lib/invoice-payment-state';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';

/** The finance report filters and their values; the API checks the same lists. */
export const FINANCE_FILTER_OPTIONS = {
  periodBasis: ['issued', 'billing'],
  status: ['draft', 'issued', 'paid', 'void', 'credited'],
  recipientType: ['driver', 'fleet', 'member'],
  paymentMethod: RECEIVED_PAYMENT_METHODS,
  groupBy: ['month', 'period'],
  refundSource: ['provider', 'recorded'],
} as const satisfies Record<string, readonly string[]>;

export type FinanceFilterKey = keyof typeof FINANCE_FILTER_OPTIONS;
export type FinanceFilterValues = Partial<Record<FinanceFilterKey, string>>;

const FILTER_KEYS = Object.keys(FINANCE_FILTER_OPTIONS) as FinanceFilterKey[];

/** Filters with a default value instead of All. */
const REQUIRED: ReadonlySet<FinanceFilterKey> = new Set(['periodBasis', 'groupBy']);

/**
 * The locale key prefix of each filter's option labels. Status and payment method read the
 * keys the invoice and finance pages use, so a value has one label everywhere.
 */
export const OPTION_LABELS: Record<FinanceFilterKey, string> = {
  periodBasis: 'reports.finance.periodBases',
  status: 'invoices.status',
  recipientType: 'reports.finance.recipientTypes',
  paymentMethod: 'finance.paymentMethods',
  groupBy: 'reports.finance.groupBys',
  refundSource: 'reports.finance.refundSources',
};

function isFinanceFilter(key: string): key is FinanceFilterKey {
  return (FILTER_KEYS as string[]).includes(key);
}

/** The finance filters a report type takes, in display order. */
export function financeFiltersOf(typeFilters: readonly string[]): FinanceFilterKey[] {
  return FILTER_KEYS.filter((key) => typeFilters.includes(key));
}

/** The finance filter values stored in a report's or schedule's filters. */
export function readFinanceFilterValues(
  filters: Record<string, string> | null | undefined,
): FinanceFilterValues {
  const values: FinanceFilterValues = {};
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (isFinanceFilter(key) && value !== '') values[key] = value;
  }
  return values;
}

/**
 * The filters to send for a report type: `base` without any dashboard filter the type does
 * not take (a site filter kept from another type), plus the finance values it takes.
 */
export function reportFiltersFor(
  base: Record<string, string>,
  typeFilters: readonly string[],
  values: FinanceFilterValues,
  dashboardFilters: readonly string[],
): Record<string, string> {
  const filters: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (isFinanceFilter(key)) continue;
    if (!dashboardFilters.includes(key) || typeFilters.includes(key)) filters[key] = value;
  }
  for (const key of financeFiltersOf(typeFilters)) {
    const value = values[key];
    if (value != null && value !== '') filters[key] = value;
  }
  return filters;
}

/** The dashboard filters every report type may take, finance and station filters together. */
export const DASHBOARD_REPORT_FILTERS: readonly string[] = [
  'siteId',
  'stationId',
  'driverId',
  ...FILTER_KEYS,
];

export function FinanceReportFilters({
  idPrefix,
  typeFilters,
  values,
  onChange,
}: {
  idPrefix: string;
  typeFilters: readonly string[];
  values: FinanceFilterValues;
  onChange: (values: FinanceFilterValues) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const keys = financeFiltersOf(typeFilters);
  if (keys.length === 0) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2 items-start">
      {keys.map((key) => {
        const required = REQUIRED.has(key);
        const value = values[key] ?? (required ? FINANCE_FILTER_OPTIONS[key][0] : '');
        return (
          <div key={key} className="space-y-2">
            <Label htmlFor={`${idPrefix}-${key}`} className="leading-6">
              {t(`reports.finance.${key}`)}
            </Label>
            <Select
              id={`${idPrefix}-${key}`}
              value={value}
              onChange={(e) => {
                onChange({ ...values, [key]: e.target.value });
              }}
            >
              {!required && <option value="">{t('common.all')}</option>}
              {FINANCE_FILTER_OPTIONS[key].map((option) => (
                <option key={option} value={option}>
                  {t(`${OPTION_LABELS[key]}.${option}`, option)}
                </option>
              ))}
            </Select>
          </div>
        );
      })}
    </div>
  );
}
