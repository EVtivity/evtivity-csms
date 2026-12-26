// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';
import { dispatchSystemNotification } from '@evtivity/lib';
import { centsToMajorInput } from '@evtivity/lib/currency';
import type { PaymentLogger } from './context.js';
import { isAttentionEmpty } from './payment-settlement.js';
import type { PaymentAttention } from './payment-settlement.js';

/** System event sent to operators when a payment needs a person. */
export const PAYMENT_ATTENTION_EVENT = 'operator.PaymentsNeedAttention';

/** Operators with this permission, and access to every site, get it (as the reconciliation page). */
export const PAYMENT_ATTENTION_PERMISSION = 'payments:write';

/** Payments one notice names; the counts cover all. */
const NAMED_PAYMENTS = 20;

export interface PaymentAttentionInput extends PaymentAttention {
  /** Differences the daily reconciliation found; 0 in a notice of the settlement job. */
  differences: number;
}

/** The page where an operator acts on a payment: its session's payment, or its reservation. */
function paymentPage(
  csmsUrl: string,
  row: { session_id: string | null; reservation_id: string | null } | undefined,
): string {
  const base = csmsUrl.replace(/\/+$/, '');
  if (row?.session_id != null) return `${base}/sessions/${row.session_id}?tab=payment`;
  if (row?.reservation_id != null) return `${base}/reservations/${row.reservation_id}`;
  return '';
}

/** One entry: `42 (7Kd..., 12.50 EUR) https://csms.example/sessions/7Kd...?tab=payment`. */
function entry(id: string, facts: Array<string | null>, page: string): string {
  const known = facts.filter((fact) => fact != null).join(', ');
  return [id, known === '' ? '' : `(${known})`, page].filter((part) => part !== '').join(' ');
}

/** The payments as entries, joined with "; ". Data only, no wording to translate. */
async function namePayments(ids: number[], csmsUrl: string): Promise<string> {
  if (ids.length === 0) return '';
  const named = ids.slice(0, NAMED_PAYMENTS);
  const rows = await client<
    Array<{
      id: number;
      session_id: string | null;
      reservation_id: string | null;
      cost_cents: number | null;
      currency: string;
    }>
  >`
    SELECT pr.id, pr.session_id, pr.reservation_id, upper(pr.currency) AS currency,
           coalesce(cs.final_cost_cents, (pr.metadata -> 'feeRequest' ->> 'grossCents')::int,
                    pr.captured_amount_cents) AS cost_cents
    FROM payment_records pr
    LEFT JOIN charging_sessions cs ON cs.id = pr.session_id
    WHERE pr.id IN ${client(named)}
    ORDER BY pr.id`;
  const list = rows.map((row) => {
    const of = row.session_id ?? row.reservation_id;
    const amount =
      row.cost_cents == null ? null : `${centsToMajorInput(row.cost_cents)} ${row.currency}`;
    return entry(String(row.id), [of, amount], paymentPage(csmsUrl, row));
  });
  return ids.length > named.length ? `${list.join('; ')}; ...` : list.join('; ');
}

/** Captures and releases at payment terminals, named by their session. */
function nameTerminals(terminals: PaymentAttention['terminals'], csmsUrl: string): string {
  const list = terminals
    .slice(0, NAMED_PAYMENTS)
    .map(({ transactionId, sessionId, amountCents, currency }) => {
      const amount = `${centsToMajorInput(amountCents)} ${currency}`;
      const page = paymentPage(csmsUrl, { session_id: sessionId, reservation_id: null });
      return entry(transactionId, [sessionId, amount], page);
    });
  return terminals.length > list.length ? `${list.join('; ')}; ...` : list.join('; ');
}

/** The refunds that came back, named like the payments: `42 (7Kd..., 12.50 EUR)`, the amount of the refund. */
async function nameRefunds(
  refunds: PaymentAttention['returned'],
  csmsUrl: string,
): Promise<string> {
  if (refunds.length === 0) return '';
  const named = refunds.slice(0, NAMED_PAYMENTS);
  const ids = named.map((r) => r.paymentRecordId);
  const rows = await client<
    Array<{
      id: number;
      session_id: string | null;
      reservation_id: string | null;
      currency: string;
    }>
  >`
    SELECT id, session_id, reservation_id, upper(currency) AS currency
    FROM payment_records WHERE id IN ${client(ids)}`;
  const list = named.map(({ paymentRecordId, amountCents }) => {
    const row = rows.find((r) => r.id === paymentRecordId);
    const amount = `${centsToMajorInput(amountCents)} ${row?.currency ?? ''}`.trim();
    const of = row?.session_id ?? row?.reservation_id ?? null;
    return entry(String(paymentRecordId), [of, amount], paymentPage(csmsUrl, row));
  });
  return refunds.length > named.length ? `${list.join('; ')}; ...` : list.join('; ');
}

/**
 * Tells the operators who manage payments which ones need them: outcomes the
 * provider did not give for a day (payment terminals included), holds that are
 * left to them, payments it refused, payments found at the
 * provider and recorded now, paid sessions that an open invoice bills too, refunds that came back, and differences of the reconciliation. Nothing to
 * tell sends nothing. Fail-open (P9): an error is logged at warn.
 */
export async function notifyPaymentAttention(
  input: PaymentAttentionInput,
  deps: {
    templatesDirs: string[];
    /** The address of the CSMS dashboard (`CSMS_URL`), for the links. */
    csmsUrl: string;
    logger: PaymentLogger;
  },
): Promise<number> {
  if (isAttentionEmpty(input) && input.differences === 0) return 0;
  try {
    const recipients = await client`
      SELECT u.id, u.email, u.phone, u.first_name, u.last_name, u.language, u.timezone
      FROM users u
      WHERE u.is_active AND u.has_all_site_access
        AND EXISTS (SELECT 1 FROM user_permissions p
          WHERE p.user_id = u.id AND p.permission = ${PAYMENT_ATTENTION_PERMISSION})
      ORDER BY u.id`;
    if (recipients.length === 0) {
      deps.logger.warn({ ...input }, 'No operator to tell about payments that need attention');
      return 0;
    }
    const { unknown, left, failed, found, invoiced, returned, terminals } = input;
    const { csmsUrl } = deps;
    const lists = [unknown, left, failed, found, invoiced, returned, terminals];
    const variables = {
      totalCount: lists.reduce((sum, list) => sum + list.length, input.differences),
      unknownCount: input.unknown.length + input.terminals.length,
      unknownPayments: [
        await namePayments(input.unknown, csmsUrl),
        nameTerminals(input.terminals, csmsUrl),
      ]
        .filter((names) => names !== '')
        .join('; '),
      leftCount: input.left.length,
      leftPayments: await namePayments(input.left, csmsUrl),
      failedCount: input.failed.length,
      failedPayments: await namePayments(input.failed, csmsUrl),
      foundCount: input.found.length,
      foundPayments: await namePayments(input.found, csmsUrl),
      invoicedCount: input.invoiced.length,
      invoicedPayments: await namePayments(input.invoiced, csmsUrl),
      returnedCount: input.returned.length,
      returnedRefunds: await nameRefunds(input.returned, csmsUrl),
      differenceCount: input.differences,
      paymentsUrl: `${csmsUrl.replace(/\/+$/, '')}/payments?needsAttention=true`,
    };
    for (const user of recipients) {
      await dispatchSystemNotification(
        client,
        PAYMENT_ATTENTION_EVENT,
        {
          email: user['email'] as string,
          phone: (user['phone'] as string | null) ?? undefined,
          firstName: (user['first_name'] as string | null) ?? undefined,
          lastName: (user['last_name'] as string | null) ?? undefined,
          language: user['language'] as string,
          timezone: user['timezone'] as string,
          userId: user['id'] as string,
        },
        variables,
        deps.templatesDirs,
      );
    }
    return recipients.length;
  } catch (err) {
    deps.logger.warn({ err }, 'Operators not told about payments that need attention');
    return 0;
  }
}
