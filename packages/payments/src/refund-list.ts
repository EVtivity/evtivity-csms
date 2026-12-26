// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The rules of a payment's refunds. The list `provider_refunds`, one entry per refund of the
 * provider, is the only truth; the refunded amounts, the status and the open
 * refund follow from it. Pure functions: `recordRefunds` (payment-records.ts)
 * is the only writer.
 */

import type { OpenPaymentCall, ProviderRefundEntry } from '@evtivity/database';
import { topUpCharges } from './top-ups.js';
import type { ChargeRecord, TopUpCharge } from './top-ups.js';
import type { PaymentStatus, RefundState } from './types.js';

/** What the rules read of a payment record. */
export interface RefundRecord extends ChargeRecord {
  id: number;
  status: PaymentStatus;
  providerRefunds: ProviderRefundEntry[];
  openCall: OpenPaymentCall | null;
  updatedAt: Date;
}

/** One refund as the provider reports it. */
export interface ReportedRefund {
  refundId: string;
  /** The charge refunded: the hold or a top-up. */
  paymentId: string;
  amountCents: number;
  state: RefundState;
  /** The idempotency key we asked for it with; absent when the report does not name it. */
  key?: string | null;
  /** When the provider made it; default now. */
  createdAt?: Date;
}

export interface RefundReport {
  refunds: readonly ReportedRefund[];
  /** The charges whose refunds were all read: what was only kept as an amount is replaced. */
  allOf?: readonly string[];
}

/** An entry that is new or has a new state. */
export interface RefundChange {
  entry: ProviderRefundEntry;
  from: RefundState | null;
}

/** The statuses that follow from the refunds. */
const CAPTURED: ReadonlySet<PaymentStatus> = new Set([
  'captured',
  'partially_refunded',
  'refunded',
]);

/** A state is only replaced by a later one, so an old event changes nothing. */
const ORDER: Record<RefundState, number> = { pending: 0, succeeded: 1, failed: 2 };

function sum(entries: readonly { amountCents: number }[]): number {
  return entries.reduce((total, e) => total + e.amountCents, 0);
}

/**
 * The refunds of a payment. An amount an earlier release refunded without
 * listing it is one entry of its own kind (`earlier`) per charge.
 */
export function refundList(record: RefundRecord): ProviderRefundEntry[] {
  const list = record.providerRefunds;
  const topUps = topUpCharges(record);
  const isTopUp = new Set(topUps.map((t) => t.paymentId));
  const listed = (of: (paymentId: string) => boolean) =>
    sum(list.filter((r) => r.state === 'succeeded' && of(r.paymentId)));
  const at = record.updatedAt.toISOString();
  const earlier = [
    {
      paymentId: record.providerPaymentId ?? '',
      amountCents:
        record.refundedAmountCents -
        topUps.reduce((total, t) => total + t.refundedCents, 0) -
        listed((id) => !isTopUp.has(id)),
    },
    ...topUps.map((t) => ({
      paymentId: t.paymentId,
      amountCents: t.refundedCents - listed((id) => id === t.paymentId),
    })),
  ]
    .filter((e) => e.amountCents > 0)
    .map(
      (e): ProviderRefundEntry => ({
        refundId: `earlier_${String(record.id)}_${e.paymentId}`,
        ...e,
        state: 'succeeded',
        kind: 'earlier',
        requestedAt: at,
        settledAt: at,
      }),
    );
  return earlier.length === 0 ? list : [...earlier, ...list];
}

/** The list after a report, and what changed. */
export function mergeRefunds(
  record: RefundRecord,
  report: RefundReport,
): { list: ProviderRefundEntry[]; changes: RefundChange[] } {
  const now = new Date().toISOString();
  const read = new Set(report.allOf);
  const list = refundList(record).filter((r) => r.kind !== 'earlier' || !read.has(r.paymentId));
  const changes: RefundChange[] = [];
  for (const { refundId, paymentId, amountCents, state, key, createdAt } of report.refunds) {
    const at = list.findIndex((r) => r.refundId === refundId);
    const known = list[at];
    if (known == null) {
      const requestedAt = createdAt?.toISOString() ?? now;
      const entry: ProviderRefundEntry = {
        refundId,
        paymentId,
        amountCents,
        state,
        requestedAt,
        ...(state !== 'pending' ? { settledAt: requestedAt } : {}),
        ...(key != null ? { key } : {}),
      };
      list.push(entry);
      changes.push({ entry, from: null });
      continue;
    }
    const moves = ORDER[state] > ORDER[known.state];
    const ours = known.key ?? key;
    // It was done, and the money came back: a person has to know. The two
    // events can arrive in either order.
    const cameBack =
      known.cameBack == null &&
      ((known.state === 'succeeded' && state === 'failed') ||
        (known.state === 'failed' && state === 'succeeded'));
    const entry: ProviderRefundEntry = {
      ...known,
      ...(ours != null ? { key: ours } : {}),
      ...(moves ? { state, settledAt: now } : {}),
      ...(cameBack ? { cameBack: 'to_tell' as const } : {}),
    };
    list[at] = entry;
    if (moves) changes.push({ entry, from: known.state });
  }
  return { list, changes };
}

/** The refunded amounts and the status that follow from the list. */
export function refundTotals(
  record: RefundRecord,
  list: readonly ProviderRefundEntry[],
): { status: PaymentStatus; refundedAmountCents: number; topUps: TopUpCharge[] } {
  const topUps = topUpCharges(record);
  if (!CAPTURED.has(record.status)) {
    // Nothing was taken, as far as is known: the capture counts the list again.
    return { status: record.status, refundedAmountCents: record.refundedAmountCents, topUps };
  }
  const captured = record.capturedAmountCents ?? 0;
  const done = list.filter((r) => r.state === 'succeeded');
  const refundedTopUps = topUps.map((t) => ({
    ...t,
    refundedCents: Math.min(t.amountCents, sum(done.filter((r) => r.paymentId === t.paymentId))),
  }));
  const isTopUp = new Set(topUps.map((t) => t.paymentId));
  const ofHold = Math.min(
    Math.max(0, captured - sum(topUps)),
    sum(done.filter((r) => !isTopUp.has(r.paymentId))),
  );
  const refundedAmountCents = Math.min(
    captured,
    refundedTopUps.reduce((total, t) => total + t.refundedCents, ofHold),
  );
  return {
    status:
      refundedAmountCents === 0
        ? 'captured'
        : refundedAmountCents >= captured
          ? 'refunded'
          : 'partially_refunded',
    refundedAmountCents,
    topUps: refundedTopUps,
  };
}

/** How many refunds of this payment the provider refused outright (`metadata.refundRefusals`). */
export function refundRefusals(record: { metadata: unknown }): number {
  const count = (record.metadata as { refundRefusals?: unknown } | null)?.refundRefusals;
  return typeof count === 'number' ? count : 0;
}

/** The keys of `metadata` a report changes. */
export function refundMetadata(
  record: { metadata: unknown },
  topUps: TopUpCharge[],
  refused: boolean,
): Record<string, unknown> {
  return {
    ...(topUps.length > 0 ? { topUps } : {}),
    ...(refused ? { refundRefusals: refundRefusals(record) + 1 } : {}),
  };
}

/** The list once operators were told about the refunds that came back. */
export function toldRefunds(list: readonly ProviderRefundEntry[]): ProviderRefundEntry[] {
  return list.map((r) => (r.cameBack === 'to_tell' ? { ...r, cameBack: 'told' } : r));
}

/**
 * What stays of an open refund: the pieces whose key the list does not hold.
 * One nobody can answer any more ends when the whole payment is refunded.
 */
export function openAfterRefunds(
  open: OpenPaymentCall | null,
  list: readonly ProviderRefundEntry[],
  status: PaymentStatus,
): OpenPaymentCall | null {
  if (open?.operation !== 'refund') return open;
  if (open.stoppedAt != null && status === 'refunded') return null;
  const answered = new Set(list.map((r) => r.key));
  const pieces = open.request.pieces.filter((p) => !answered.has(p.key));
  if (pieces.length === open.request.pieces.length) return open;
  const [first] = pieces;
  if (first == null) return null;
  return {
    ...open,
    key: first.key,
    request: { ...open.request, amountCents: sum(pieces), pieces },
  };
}

/** The refunds the provider carried out. More than the refunded amount: the record cannot take them. */
export function succeededCents(record: RefundRecord): number {
  return sum(record.providerRefunds.filter((r) => r.state === 'succeeded'));
}

/** What can still be refunded: neither refunded, nor on its way, nor asked for without an answer. */
export function refundRoom(record: RefundRecord): number {
  const waiting = sum(record.providerRefunds.filter((r) => r.state === 'pending'));
  const open = record.openCall;
  // A stopped refund is over: an operator looks at it and may ask again.
  const asked =
    open?.operation === 'refund' && open.stoppedAt == null ? open.request.amountCents : 0;
  return (record.capturedAmountCents ?? 0) - record.refundedAmountCents - waiting - asked;
}
