// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { RECEIVED_PAYMENT_METHODS } from '@evtivity/lib/invoice-payment-state';
import { validDay } from '@/hooks/use-url-date-range';
import { endOfDay, startOfDay } from '@/lib/invoice-list-filters';

/** The row sources of `GET /v1/finance/payments`. */
export const PAYMENT_SOURCES = ['ledger', 'provider', 'refund'] as const;
export type PaymentSource = (typeof PAYMENT_SOURCES)[number];

/** The state of a recorded payment (ledger row). */
export const LEDGER_PAYMENT_STATUSES = [
  'held',
  'unallocated',
  'partially_allocated',
  'allocated',
  'refunded',
  'reversed',
] as const;
/** The status of a credit card payment (payment record). */
export const PROVIDER_PAYMENT_STATUSES = [
  'pending',
  'pre_authorized',
  'captured',
  'partially_refunded',
  'refunded',
  'failed',
  'cancelled',
] as const;
/** The state of a refund row. */
export const REFUND_STATUSES = ['pending', 'succeeded', 'failed'] as const;

/** The status values the filter offers for a source; every value without one. */
export function statusesForSource(source: PaymentSource | undefined): readonly string[] {
  if (source === 'ledger') return LEDGER_PAYMENT_STATUSES;
  if (source === 'provider') return PROVIDER_PAYMENT_STATUSES;
  if (source === 'refund') return REFUND_STATUSES;
  return [
    ...new Set<string>([
      ...LEDGER_PAYMENT_STATUSES,
      ...PROVIDER_PAYMENT_STATUSES,
      ...REFUND_STATUSES,
    ]),
  ];
}

export interface PaymentFilters {
  source?: PaymentSource;
  method?: string;
  status?: string;
  /** `YYYY-MM-DD` days in the browser time zone, both included. */
  from?: string;
  to?: string;
  unassigned?: true;
}

/** Every filter key the page keeps in the URL (the search is kept as `search`). */
export const PAYMENT_FILTER_KEYS = [
  'source',
  'method',
  'status',
  'from',
  'to',
  'unassigned',
] as const satisfies ReadonlyArray<keyof PaymentFilters>;

/**
 * The filters a URL holds. A value the API would refuse reads as unset, so the
 * Dashboard link `/payments?unassigned=true` filters and a broken link lists all.
 */
export function readPaymentFilters(params: URLSearchParams): PaymentFilters {
  const filters: PaymentFilters = {};
  const source = params.get('source');
  if (source != null && (PAYMENT_SOURCES as readonly string[]).includes(source)) {
    filters.source = source as PaymentSource;
  }
  const method = params.get('method');
  if (method != null && (RECEIVED_PAYMENT_METHODS as readonly string[]).includes(method)) {
    filters.method = method;
  }
  const status = params.get('status');
  if (status != null && statusesForSource(filters.source).includes(status)) {
    filters.status = status;
  }
  const from = validDay(params.get('from'));
  if (from !== '') filters.from = from;
  const to = validDay(params.get('to'));
  if (to !== '') filters.to = to;
  if (params.get('unassigned') === 'true') filters.unassigned = true;
  return filters;
}

/** The query parameters of `GET /v1/finance/payments`: whole days as instants of the browser. */
export function paymentListApiParams(filters: PaymentFilters): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.source != null) params['source'] = filters.source;
  if (filters.method != null) params['method'] = filters.method;
  if (filters.status != null) params['status'] = filters.status;
  if (filters.from != null) params['from'] = startOfDay(filters.from);
  if (filters.to != null) params['to'] = endOfDay(filters.to);
  if (filters.unassigned === true) params['unassigned'] = 'true';
  return params;
}
