// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { QueryClient } from '@tanstack/react-query';

/** One allocation of a received payment to an invoice. */
export interface PaymentAllocation {
  id: number;
  invoiceId: string;
  invoiceNumber: string;
  amountCents: number;
  releasedAt: string | null;
  releasedReason: string | null;
  createdAt: string;
}

/** `GET /v1/received-payments/:id`. */
export interface ReceivedPaymentDetail {
  id: string;
  currency: string;
  amountCents: number;
  allocatedCents: number;
  remainderCents: number;
  receivedAt: string;
  method: string;
  reference: string | null;
  note: string | null;
  payerDriverId: string | null;
  payerFleetId: string | null;
  payerName: string | null;
  refundedCents: number;
  refundedAt: string | null;
  refundReference: string | null;
  reversedAt: string | null;
  reversedReason: string | null;
  createdAt: string;
  allocations: PaymentAllocation[];
}

export function receivedPaymentKey(id: string): readonly unknown[] {
  return ['received-payments', id];
}

export const REASON_MAX = 500;
export const REFERENCE_MAX = 200;

/** Every view a ledger write changes: the payment, the invoices, the finance figures and the history. */
export function invalidateLedgerViews(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ['received-payments'] });
  void queryClient.invalidateQueries({ queryKey: ['invoices'] });
  void queryClient.invalidateQueries({ queryKey: ['finance'] });
  void queryClient.invalidateQueries({ queryKey: ['audit', 'received_payment'] });
}
