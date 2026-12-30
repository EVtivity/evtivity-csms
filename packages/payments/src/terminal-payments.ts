// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Card payments at a payment terminal (features/payment-terminals.md). The
// only caller of a terminal provider's money operations and the only writer of
// `payment_terminal_transactions` (P3, guard test
// `terminal-transaction-writer-guard.test.ts`); it writes `payment_records`
// through payment-records.ts. Every provider call is preceded by a row in a
// known intermediate state (P4), every UPDATE names its from-states (P5), and
// every key comes from a globally unique id (P7). Starting the charging
// transaction, prompts and notices are the caller's (services).

import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import {
  chargingSessions,
  db,
  getCompanyCurrency,
  guestSessions,
  paymentTerminals,
  paymentTerminalTransactions,
  webhookEvents,
} from '@evtivity/database';
import {
  isTerminalAmount,
  isTerminalProviderId,
  TerminalProviderError,
  type PaymentTerminalProvider,
  type PaymentTerminalRegistry,
  type TerminalEvent,
  type TerminalProviderId,
  type TerminalTxnResult,
} from '@evtivity/payment-terminals';
import {
  PAYMENT_TERMINAL_CARD_TIMEOUT_SECONDS,
  PAYMENT_TERMINAL_DEFAULT_HOLD_CENTS,
} from '@evtivity/lib';
import type { PaymentContext } from './context.js';
import type { UnansweredTerminal } from './payment-watch.js';
import {
  PaymentProviderNotConfiguredError,
  PaymentProviderUnavailableError,
  PaymentValidationError,
  WebhookNotConfiguredError,
} from './errors.js';
import { terminalAuthKey, terminalCaptureKey, terminalVoidKey } from './idempotency-keys.js';
import { inPaymentTransaction, recordTerminalCapture } from './payment-records.js';
import type { PaymentRecord } from './payment-records.js';
import { Outages } from './outages.js';
import { callErrorOutcome, isNoAnswer } from './provider-failure.js';
import { recordReportedRefund } from './refunds.js';
import type { RefundSource } from './refunds.js';
import { holdTerms } from './session-payments.js';
import { withWebhookEventLock } from './webhooks.js';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';

export type TerminalTransaction = typeof paymentTerminalTransactions.$inferSelect;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A stale claim older than this is resumed by the reconciliation. */
export const TERMINAL_CLAIM_STALE_MS = 2 * 60_000;
/** An authorized hold whose charging never started is voided after this. */
export const TERMINAL_UNSTARTED_HOLD_MS = 2 * 60_000;
/** An ended session whose hold is still authorized is settled by the reconciliation after this. */
export const TERMINAL_ENDED_SETTLE_DELAY_MS = 10 * 60_000;

/** The registry of the context, or a loud failure: a terminal operation outside a terminal process is a bug. */
export function terminalRegistry(ctx: PaymentContext): PaymentTerminalRegistry {
  if (ctx.terminals == null) {
    throw new Error('This process has no payment terminal registry');
  }
  return ctx.terminals;
}

async function providerOf(
  ctx: PaymentContext,
  id: string,
): Promise<PaymentTerminalProvider | null> {
  if (!isTerminalProviderId(id)) return null;
  return terminalRegistry(ctx).getProvider(id);
}

async function readTxn(
  id: string,
  executor: Pick<typeof db, 'select'> = db,
): Promise<TerminalTransaction | null> {
  const [row] = await executor
    .select()
    .from(paymentTerminalTransactions)
    .where(eq(paymentTerminalTransactions.id, id));
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

export interface StartTerminalPaymentInput {
  terminalId: string;
  /** Operator override (a test payment); default the site or company hold amount. */
  amountCents?: number;
  /** The receipt address the driver gave, if any. */
  receiptEmail?: string | null;
  /** The OCPP EVSE ids a station-wide terminal offers (empty: paired to one EVSE). */
  evseChoices: readonly number[];
  /** The OCPP EVSE id of a terminal paired to one connector, else null. */
  evseNumber: number | null;
}

export type StartTerminalPaymentOutcome =
  | { kind: 'started'; transaction: TerminalTransaction }
  | { kind: 'not_found' }
  | { kind: 'inactive' }
  | { kind: 'not_paired' }
  | { kind: 'hardware' }
  | { kind: 'busy' }
  /** An approved hold nobody has used waits for the same connector (`unusedHoldConnectors`). */
  | { kind: 'hold_unused' }
  | { kind: 'invalid_amount' }
  | { kind: 'not_configured'; provider: string }
  | { kind: 'provider_error'; error: TerminalProviderError; transaction: TerminalTransaction };

/**
 * Opens a hold on the terminal: the transaction row first (`requested`, with
 * the site, station and EVSE of the pairing stamped), then the provider call
 * keyed by the row id. One open payment per device: a terminal with a
 * payment `requested` or `presenting` answers `busy`. An approved hold nobody
 * has used keeps its connector: a payment for it answers `hold_unused`, and a
 * station-wide terminal offers only the other connectors: they are stored on the
 * row, and `applyTerminalTxnResult` accepts no other one. A provider failure whose
 * outcome is unknown (timeout, 5xx) leaves the row `requested` for the
 * reconciliation (never a second start with a new key); a refusal fails it.
 */
export async function startTerminalPayment(
  input: StartTerminalPaymentInput,
  ctx: PaymentContext,
): Promise<StartTerminalPaymentOutcome> {
  const prepared = await db.transaction(async (tx) => {
    const [terminal] = await tx
      .select()
      .from(paymentTerminals)
      .where(eq(paymentTerminals.id, input.terminalId))
      .for('update');
    if (terminal == null) return { kind: 'not_found' as const };
    if (terminal.status !== 'active') return { kind: 'inactive' as const };
    if (terminal.integrationMode !== 'cloud') return { kind: 'hardware' as const };
    if (terminal.stationId == null || terminal.providerDeviceId == null) {
      return { kind: 'not_paired' as const };
    }
    const [open] = await tx
      .select({ id: paymentTerminalTransactions.id })
      .from(paymentTerminalTransactions)
      .where(
        and(
          eq(paymentTerminalTransactions.paymentTerminalId, terminal.id),
          inArray(paymentTerminalTransactions.state, ['requested', 'presenting']),
        ),
      )
      .limit(1);
    if (open != null) return { kind: 'busy' as const };
    const evseChoices = connectorsWithoutUnusedHold(
      input,
      await unusedHoldConnectors(tx, terminal.id, terminal.stationId),
    );
    if (evseChoices == null) return { kind: 'hold_unused' as const };
    // One connector left: the payment is for it, whatever the reply says about a connector.
    const evseNumber =
      input.evseNumber ?? (evseChoices.length === 1 ? (evseChoices[0] ?? null) : null);
    // The site's hold amount (the payout account is not involved: the
    // operator's own merchant account at the gateway takes the money).
    const siteHold = (await holdTerms(ctx, terminal.siteId)).preAuthAmountCents;
    const amount =
      input.amountCents ?? (siteHold > 0 ? siteHold : PAYMENT_TERMINAL_DEFAULT_HOLD_CENTS);
    if (!isTerminalAmount(amount)) return { kind: 'invalid_amount' as const };
    const currency = (await getCompanyCurrency()).toUpperCase();
    const now = new Date();
    const [row] = await tx
      .insert(paymentTerminalTransactions)
      .values({
        paymentTerminalId: terminal.id,
        provider: terminal.provider,
        siteId: terminal.siteId,
        stationId: terminal.stationId,
        evseNumber,
        offeredEvses: evseChoices.length > 0 ? [...evseChoices] : null,
        state: 'requested',
        currency,
        requestedCents: amount,
        receiptEmail: input.receiptEmail ?? null,
        requestedAt: now,
        expiresAt: new Date(now.getTime() + (PAYMENT_TERMINAL_CARD_TIMEOUT_SECONDS + 120) * 1000),
      })
      .returning();
    if (row == null) throw new Error('Terminal transaction insert returned no row');
    announceTerminalTransactionChange(row);
    return { kind: 'ready' as const, row, deviceId: terminal.providerDeviceId, evseChoices };
  });
  if (prepared.kind !== 'ready') return prepared;
  const { row, deviceId, evseChoices } = prepared;
  const provider = await providerOf(ctx, row.provider);
  if (provider == null) {
    await failTxn(row.id, ['requested'], 'provider_not_configured');
    return { kind: 'not_configured', provider: row.provider };
  }
  let result: TerminalTxnResult;
  try {
    result = await provider.startPayment({
      providerDeviceId: deviceId,
      amountCents: row.requestedCents,
      currency: row.currency,
      idempotencyKey: terminalAuthKey(row.id),
      reference: row.id,
      timeoutSeconds: PAYMENT_TERMINAL_CARD_TIMEOUT_SECONDS,
      evseChoices,
    });
  } catch (err: unknown) {
    const error =
      err instanceof TerminalProviderError
        ? err
        : new TerminalProviderError('unavailable', 'The terminal provider call failed', {
            cause: err,
          });
    if (!error.retryable && error.kind !== 'unavailable') {
      await failTxn(row.id, ['requested'], `start_${error.kind}`);
    } else {
      ctx.logger.warn(
        { terminalTransactionId: row.id, kind: error.kind },
        'Terminal payment start outcome unknown; the reconciliation looks it up',
      );
    }
    return { kind: 'provider_error', error, transaction: (await readTxn(row.id)) ?? row };
  }
  const applied = await applyTerminalTxnResult(row.id, result, ctx);
  return { kind: 'started', transaction: applied.transaction ?? row };
}

/**
 * An approved hold that has not paid for a session: no charging session on the
 * row nor on its guest session (the link of the row can be missing).
 */
export function isUnusedHold(
  txn: Pick<TerminalTransaction, 'state' | 'sessionId'>,
  guestChargingSessionId: string | null,
): boolean {
  return txn.state === 'authorized' && txn.sessionId == null && guestChargingSessionId == null;
}

/**
 * The connectors the unused holds of a terminal wait for at its station: the
 * OCPP EVSE id, null for a hold that any connector can use (EVSE 0, or none
 * chosen). A hold of an earlier pairing cannot be used here and is left out;
 * the reconciliation releases it.
 */
async function unusedHoldConnectors(
  tx: Tx,
  terminalId: string,
  stationId: string,
): Promise<(number | null)[]> {
  const rows = await tx
    .select({
      state: paymentTerminalTransactions.state,
      sessionId: paymentTerminalTransactions.sessionId,
      evseNumber: paymentTerminalTransactions.evseNumber,
      guestChargingSessionId: guestSessions.chargingSessionId,
    })
    .from(paymentTerminalTransactions)
    .leftJoin(guestSessions, eq(guestSessions.id, paymentTerminalTransactions.guestSessionId))
    .where(
      and(
        eq(paymentTerminalTransactions.paymentTerminalId, terminalId),
        eq(paymentTerminalTransactions.stationId, stationId),
        eq(paymentTerminalTransactions.state, 'authorized'),
      ),
    );
  return rows
    .filter((row) => isUnusedHold(row, row.guestChargingSessionId))
    .map((row) => (row.evseNumber === 0 ? null : row.evseNumber));
}

/**
 * The connectors a new payment may offer beside the unused holds, or null when
 * it has to be refused: its connector, or every connector it could offer, is
 * waited for by an approved payment.
 */
export function connectorsWithoutUnusedHold(
  input: Pick<StartTerminalPaymentInput, 'evseNumber' | 'evseChoices'>,
  unused: readonly (number | null)[],
): readonly number[] | null {
  if (unused.length === 0) return input.evseChoices;
  if (unused.includes(null)) return null;
  if (input.evseNumber != null) {
    return unused.includes(input.evseNumber) ? null : input.evseChoices;
  }
  const free = input.evseChoices.filter((evse) => !unused.includes(evse));
  return free.length > 0 ? free : null;
}

/** Why an approved payment cannot have a connector and is given back at once. */
export type TerminalConnectorRefusal =
  /** The reply names a connector the payment did not offer. */
  | 'connector_not_offered'
  /** The reply names none, and another approved payment waits for one of them. */
  | 'connector_not_chosen'
  /** Another approved payment waits for the same connector. */
  | 'connector_waited_for';

/**
 * Whether an approved payment may have its connector: the one stamped at the
 * start, else the one the provider reports. `unused` are the connectors the
 * other approved payments of the terminal wait for (`unusedHoldConnectors`).
 */
export function terminalConnectorRefusal(
  txn: Pick<TerminalTransaction, 'evseNumber' | 'offeredEvses'>,
  picked: number | null,
  unused: readonly (number | null)[],
): TerminalConnectorRefusal | null {
  if (picked != null && txn.offeredEvses != null && !txn.offeredEvses.includes(picked)) {
    return 'connector_not_offered';
  }
  if (unused.length === 0) return null;
  const evse = txn.evseNumber ?? picked;
  if (evse == null) return 'connector_not_chosen';
  return unused.includes(evse) || unused.includes(null) ? 'connector_waited_for' : null;
}

async function failTxn(
  id: string,
  from: TerminalTransaction['state'][],
  reason: string,
  executor: Pick<typeof db, 'update'> = db,
): Promise<boolean> {
  const rows = await executor
    .update(paymentTerminalTransactions)
    .set({ state: 'failed', failureReason: reason.slice(0, 500), updatedAt: new Date() })
    .where(
      and(eq(paymentTerminalTransactions.id, id), inArray(paymentTerminalTransactions.state, from)),
    )
    .returning(terminalNoticeColumns());
  for (const row of rows) announceTerminalTransactionChange(row);
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Provider results (call answers, webhooks, the reconciliation)
// ---------------------------------------------------------------------------

export type TerminalTransition =
  | 'presenting'
  | 'authorized'
  | 'declined'
  | 'expired'
  | 'failed'
  | 'voided'
  | 'captured'
  /** Approved, but given back at once: a wrong amount, or no connector (`terminalConnectorRefusal`). */
  | 'not_usable'
  /** An authorization for a row that had already ended: voided at the provider (P5). */
  | 'late_void'
  | 'none';

export interface AppliedTerminalResult {
  transition: TerminalTransition;
  transaction: TerminalTransaction | null;
  /** The provider did not answer at all (`isNoAnswer`). */
  noAnswer?: true;
}

/**
 * Applies a provider answer with compare-and-set (P5). An authorization is
 * accepted only for 1 cent up to the requested hold, in the row's currency
 * (case 102 and 106 rules); anything else is voided. An
 * authorization for a row that already ended (voided, expired, failed,
 * declined) never starts charging: the row goes to `void_requested`, so the
 * reconciliation asks until the provider confirms the void. An approval that
 * cannot have its connector (`terminalConnectorRefusal`) is voided too; that is
 * decided under the lock of the terminal, as the start is. Every path stores
 * that money was held (`approvedHold`).
 */
export async function applyTerminalTxnResult(
  txnId: string,
  result: TerminalTxnResult,
  ctx: PaymentContext,
): Promise<AppliedTerminalResult> {
  const row = await readTxn(txnId);
  if (row == null) return { transition: 'none', transaction: null };
  if (row.providerTxnRef != null && row.providerTxnRef !== result.providerTxnRef) {
    ctx.logger.error(
      { terminalTransactionId: txnId },
      'Terminal provider answered with another transaction reference; ignored',
    );
    return { transition: 'none', transaction: row };
  }
  if (result.currency != null && result.currency !== row.currency) {
    ctx.logger.error(
      { terminalTransactionId: txnId, currency: result.currency, expected: row.currency },
      'Terminal provider answered in another currency; nothing changed',
    );
    return { transition: 'none', transaction: row };
  }
  const now = new Date();
  const ref = result.providerTxnRef;
  const guard = (states: TerminalTransaction['state'][]) =>
    and(
      eq(paymentTerminalTransactions.id, txnId),
      inArray(paymentTerminalTransactions.state, states),
    );
  const set = async (
    states: TerminalTransaction['state'][],
    values: Partial<typeof paymentTerminalTransactions.$inferInsert>,
    executor: Pick<typeof db, 'update'> = db,
  ): Promise<TerminalTransaction | null> => {
    const [updated] = await executor
      .update(paymentTerminalTransactions)
      .set({ providerTxnRef: ref, updatedAt: now, ...values })
      .where(guard(states))
      .returning();
    if (updated != null) announceTerminalTransactionChange(updated);
    return updated ?? null;
  };
  switch (result.state) {
    case 'presenting': {
      const updated = await set(['requested'], { state: 'presenting' });
      return { transition: updated != null ? 'presenting' : 'none', transaction: updated ?? row };
    }
    case 'authorized': {
      const authorized = result.authorizedCents ?? row.requestedCents;
      const held = approvedHold(row, authorized, result, now);
      const outOfRange = !isTerminalAmount(authorized) || authorized > row.requestedCents;
      const picked = result.evseId != null && result.evseId > 0 ? result.evseId : null;
      const { updated, refusal } = await db.transaction(async (tx) => {
        // The lock the start takes: no other payment of the terminal is approved meanwhile.
        await tx
          .select({ id: paymentTerminals.id })
          .from(paymentTerminals)
          .where(eq(paymentTerminals.id, row.paymentTerminalId))
          .for('update');
        const unused =
          row.stationId == null
            ? []
            : await unusedHoldConnectors(tx, row.paymentTerminalId, row.stationId);
        const refused = outOfRange
          ? 'authorized_amount_out_of_range'
          : terminalConnectorRefusal(row, picked, unused);
        const changed = await set(
          ['requested', 'presenting'],
          {
            ...held,
            ...(refused != null
              ? { state: 'void_requested', failureReason: refused, pendingOperationAt: now }
              : {
                  state: 'authorized',
                  ...(row.evseNumber == null && picked != null ? { evseNumber: picked } : {}),
                }),
            ...(result.receiptUrl != null ? { receiptUrl: result.receiptUrl } : {}),
          },
          tx,
        );
        return { updated: changed, refusal: refused };
      });
      if (updated != null && refusal != null) {
        ctx.logger.warn(
          { terminalTransactionId: txnId, refusal, picked, authorized },
          'An approved terminal payment cannot be used; voiding the hold',
        );
        const voided = await voidTerminalTransaction(txnId, refusal, ctx);
        return { transition: 'not_usable', transaction: voided.transaction ?? updated };
      }
      if (updated != null) return { transition: 'authorized', transaction: updated };
      const current = (await readTxn(txnId)) ?? row;
      if (current.state === 'void_requested') {
        // Approved while the void was asked for: the void now has money to release.
        const noted = await set(['void_requested'], approvedHold(current, authorized, result, now));
        return { transition: 'none', transaction: noted ?? current };
      }
      if (['voided', 'expired', 'failed', 'declined'].includes(current.state)) {
        ctx.logger.warn(
          { terminalTransactionId: txnId, state: current.state },
          'Terminal authorization arrived after the payment ended; voiding the hold',
        );
        const reason = current.failureReason ?? 'late_authorization';
        await set([current.state], {
          state: 'void_requested',
          failureReason: reason,
          pendingOperationAt: now,
          ...approvedHold(current, authorized, result, now),
        });
        const voided = await voidTerminalTransaction(txnId, reason, ctx);
        return { transition: 'late_void', transaction: voided.transaction ?? current };
      }
      return { transition: 'none', transaction: current };
    }
    case 'declined': {
      const updated = await set(['requested', 'presenting'], {
        state: 'declined',
        declineCode: result.declineCode,
      });
      return { transition: updated != null ? 'declined' : 'none', transaction: updated ?? row };
    }
    case 'expired': {
      const updated = await set(['requested', 'presenting', 'authorized'], {
        state: 'expired',
        ...approvedHold(row, result.authorizedCents, result, now),
      });
      return { transition: updated != null ? 'expired' : 'none', transaction: updated ?? row };
    }
    case 'failed': {
      const updated = await set(['requested', 'presenting'], {
        state: 'failed',
        failureReason: 'provider_failed',
      });
      return { transition: updated != null ? 'failed' : 'none', transaction: updated ?? row };
    }
    case 'voided': {
      const held = approvedHold(row, result.authorizedCents, result, now);
      const updated = await set(['void_requested', 'authorized', 'presenting', 'requested'], {
        state: 'voided',
        voidedAt: now,
        ...held,
      });
      if (updated == null && Object.keys(held).length > 0) {
        // Confirmed before without the amount: now it is known that money was held.
        const noted = await set(['voided', 'expired'], held);
        return { transition: 'none', transaction: noted ?? row };
      }
      return { transition: updated != null ? 'voided' : 'none', transaction: updated ?? row };
    }
    case 'captured': {
      // An async capture confirmed later; the capture path records it.
      if (row.state !== 'capture_requested') return { transition: 'none', transaction: row };
      const amount = Math.min(result.capturedCents ?? 0, row.authorizedCents ?? 0);
      const captured = await finishCapture(row, amount, result.receiptUrl, ctx);
      return { transition: captured != null ? 'captured' : 'none', transaction: captured ?? row };
    }
    default:
      return { transition: 'none', transaction: row };
  }
}

/**
 * The columns that say a hold was approved, for every path an approval can be
 * learned on: `authorizedAt` always, the amount only within the hold (the
 * CHECK of the table). What is stored already stays. Nothing without an amount.
 */
function approvedHold(
  row: TerminalTransaction,
  authorizedCents: number | null,
  result: TerminalTxnResult,
  now: Date,
): Partial<typeof paymentTerminalTransactions.$inferInsert> {
  if (authorizedCents == null || (authorizedCents <= 0 && result.state !== 'authorized')) return {};
  const storable = isTerminalAmount(authorizedCents) && authorizedCents <= row.requestedCents;
  return {
    ...(row.authorizedAt == null ? { authorizedAt: now } : {}),
    ...(row.authorizedCents == null && storable ? { authorizedCents } : {}),
    ...(result.cardLast4 != null
      ? { cardLast4: result.cardLast4, cardBin: result.cardBin, cardBrand: result.cardBrand }
      : {}),
  };
}

/** Voids a provider reference with the void key, for a hold no row tracks any more. Fail-open (warn). */
async function voidAtProvider(provider: string, ref: string, ctx: PaymentContext): Promise<void> {
  try {
    const p = await providerOf(ctx, provider);
    await p?.void(ref, terminalVoidKey(ref));
  } catch (err: unknown) {
    ctx.logger.warn({ err, provider }, 'Void of a late terminal authorization failed');
  }
}

// ---------------------------------------------------------------------------
// Charging link
// ---------------------------------------------------------------------------

/**
 * Claims the start of charging for an authorized hold, so the call answer
 * and a webhook (or two webhook deliveries) never both send
 * RequestStartTransaction. A claim older than two minutes (its owner died)
 * may be taken again. Null when another start owns it or the hold is gone.
 */
export async function claimTerminalStart(
  txnId: string,
  now: Date = new Date(),
): Promise<TerminalTransaction | null> {
  const [row] = await db
    .update(paymentTerminalTransactions)
    .set({ pendingOperationRef: 'start', pendingOperationAt: now, updatedAt: now })
    .where(
      and(
        eq(paymentTerminalTransactions.id, txnId),
        eq(paymentTerminalTransactions.state, 'authorized'),
        isNull(paymentTerminalTransactions.guestSessionId),
        or(
          isNull(paymentTerminalTransactions.pendingOperationRef),
          lt(
            paymentTerminalTransactions.pendingOperationAt,
            new Date(now.getTime() - TERMINAL_CLAIM_STALE_MS),
          ),
        ),
      ),
    )
    .returning();
  if (row != null) announceTerminalTransactionChange(row);
  return row ?? null;
}

/** Stores the guest session the start created and ends the start claim; only an authorized row without one. */
export async function linkTerminalGuestSession(
  txnId: string,
  guestSessionId: number,
  evseNumber: number,
): Promise<boolean> {
  const rows = await db
    .update(paymentTerminalTransactions)
    .set({
      guestSessionId,
      evseNumber,
      pendingOperationRef: null,
      pendingOperationAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentTerminalTransactions.id, txnId),
        eq(paymentTerminalTransactions.state, 'authorized'),
        isNull(paymentTerminalTransactions.guestSessionId),
      ),
    )
    .returning(terminalNoticeColumns());
  for (const row of rows) announceTerminalTransactionChange(row);
  return rows.length > 0;
}

/**
 * The terminal transaction of a guest session, for the Started gate and the
 * cost ceiling: the authorized amount when the hold is `authorized`, null when
 * the guest session has no terminal transaction (a third-party kiosk through
 * POST /v1/ad-hoc-payments). `held: false` means the transaction exists but no
 * longer holds money (the gate stops the session).
 */
export async function terminalHoldOfGuestSession(
  guestSessionId: number,
): Promise<{ held: boolean; authorizedCents: number | null } | null> {
  const [row] = await db
    .select({
      state: paymentTerminalTransactions.state,
      authorizedCents: paymentTerminalTransactions.authorizedCents,
    })
    .from(paymentTerminalTransactions)
    .where(eq(paymentTerminalTransactions.guestSessionId, guestSessionId));
  if (row == null) return null;
  return { held: row.state === 'authorized', authorizedCents: row.authorizedCents };
}

/** Stamps the charging session on the transaction of its guest session (the Started projection). */
export async function linkTerminalSession(
  guestSessionId: number,
  sessionId: string,
): Promise<void> {
  const linked = await db
    .update(paymentTerminalTransactions)
    .set({ sessionId, updatedAt: new Date() })
    .where(
      and(
        eq(paymentTerminalTransactions.guestSessionId, guestSessionId),
        isNull(paymentTerminalTransactions.sessionId),
      ),
    )
    .returning(terminalNoticeColumns());
  for (const row of linked) announceTerminalTransactionChange(row);
}

// ---------------------------------------------------------------------------
// Void
// ---------------------------------------------------------------------------

/** What became of the hold of a payment that was voided. */
export type TerminalRelease = 'released' | 'nothing_to_release' | 'not_confirmed';

/**
 * What the provider really did, read from the stored payment. Null for a
 * payment that was not voided (still open, or paid). Only a confirmed end of an
 * approved hold is `released`; a missing answer is never taken for a yes. A hold
 * was approved when `authorizedAt` is set: the amount is missing when it was not
 * one the CSMS asked for (`approvedHold`).
 */
export function terminalRelease(
  txn: Pick<
    TerminalTransaction,
    'state' | 'authorizedCents' | 'authorizedAt' | 'providerTxnRef' | 'failureReason'
  >,
): TerminalRelease | null {
  const approved = txn.authorizedCents != null || txn.authorizedAt != null;
  switch (txn.state) {
    case 'voided':
      return approved ? 'released' : 'nothing_to_release';
    case 'void_requested':
      return 'not_confirmed';
    case 'expired':
      // Without a reference the start was never answered: the card may have been asked for.
      if (txn.providerTxnRef == null) return 'not_confirmed';
      return approved ? 'released' : 'nothing_to_release';
    case 'declined':
      return 'nothing_to_release';
    case 'failed':
      return approved || txn.failureReason === 'void_not_found'
        ? 'not_confirmed'
        : 'nothing_to_release';
    default:
      return null;
  }
}

/**
 * Releases a hold: `void_requested` first (P4), then the provider void keyed
 * by the reference. A row without a reference yet (the start never answered)
 * expires without a call. An unknown outcome stays `void_requested` for the
 * reconciliation; a refusal fails the row with the kind.
 */
export async function voidTerminalTransaction(
  txnId: string,
  reason: string,
  ctx: PaymentContext,
): Promise<AppliedTerminalResult> {
  const now = new Date();
  const [noRef] = await db
    .update(paymentTerminalTransactions)
    .set({ state: 'expired', failureReason: reason.slice(0, 500), updatedAt: now })
    .where(
      and(
        eq(paymentTerminalTransactions.id, txnId),
        inArray(paymentTerminalTransactions.state, ['requested', 'presenting']),
        isNull(paymentTerminalTransactions.providerTxnRef),
      ),
    )
    .returning();
  if (noRef != null) {
    announceTerminalTransactionChange(noRef);
    return { transition: 'expired', transaction: noRef };
  }
  const requested = await db
    .update(paymentTerminalTransactions)
    .set({
      state: 'void_requested',
      failureReason: reason.slice(0, 500),
      pendingOperationAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(paymentTerminalTransactions.id, txnId),
        inArray(paymentTerminalTransactions.state, ['requested', 'presenting', 'authorized']),
      ),
    )
    .returning(terminalNoticeColumns());
  for (const changed of requested) announceTerminalTransactionChange(changed);
  const row = await readTxn(txnId);
  if (row?.state !== 'void_requested' || row.providerTxnRef == null) {
    return { transition: 'none', transaction: row };
  }
  const provider = await providerOf(ctx, row.provider);
  if (provider == null) {
    ctx.logger.error(
      { terminalTransactionId: txnId },
      'Terminal void without a configured provider; retried',
    );
    return { transition: 'none', transaction: row };
  }
  try {
    const result = await provider.void(row.providerTxnRef, terminalVoidKey(row.providerTxnRef));
    if (result.state === 'voided' || result.state === 'expired') {
      const [voided] = await db
        .update(paymentTerminalTransactions)
        .set({
          state: 'voided',
          voidedAt: new Date(),
          updatedAt: new Date(),
          // The card was approved just before the void: a hold was released after all.
          ...approvedHold(row, result.authorizedCents, result, new Date()),
        })
        .where(
          and(
            eq(paymentTerminalTransactions.id, txnId),
            eq(paymentTerminalTransactions.state, 'void_requested'),
          ),
        )
        .returning();
      if (voided != null) announceTerminalTransactionChange(voided);
      // Another process may have finished it meanwhile: answer what is stored now.
      return { transition: 'voided', transaction: voided ?? (await readTxn(txnId)) ?? row };
    }
    return { transition: 'none', transaction: (await readTxn(txnId)) ?? row };
  } catch (err: unknown) {
    const kind = err instanceof TerminalProviderError ? err.kind : 'unavailable';
    if (kind === 'not_found') {
      await failTxn(txnId, ['void_requested'], 'void_not_found');
    } else {
      ctx.logger.warn(
        { err, terminalTransactionId: txnId },
        'Terminal void failed; the reconciliation retries it',
      );
    }
    return {
      transition: 'none',
      transaction: await readTxn(txnId),
      ...(isNoAnswer(err) ? { noAnswer: true as const } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

export type TerminalSettlementOutcome =
  | { kind: 'none' }
  | { kind: 'not_ended' }
  | {
      kind: 'captured';
      transaction: TerminalTransaction;
      capturedCents: number;
      paymentRecordId: number;
    }
  | {
      kind: 'voided';
      transaction: TerminalTransaction | null;
      /** The release is not answered yet; the reconciliation asks again. */
      noAnswer?: true;
    }
  /** Not known yet. `noAnswer`: the provider did not answer at all (`isNoAnswer`). */
  | { kind: 'pending'; transaction: TerminalTransaction; noAnswer?: true }
  | { kind: 'failed'; transaction: TerminalTransaction | null; reason: string };

/** The terminal transaction of a session: linked by session id, else through its guest session. */
export async function terminalTransactionOfSession(
  sessionId: string,
): Promise<TerminalTransaction | null> {
  const [direct] = await db
    .select()
    .from(paymentTerminalTransactions)
    .where(eq(paymentTerminalTransactions.sessionId, sessionId));
  if (direct != null) return direct;
  const [viaGuest] = await db
    .select({ txn: paymentTerminalTransactions })
    .from(paymentTerminalTransactions)
    .innerJoin(guestSessions, eq(guestSessions.id, paymentTerminalTransactions.guestSessionId))
    .where(eq(guestSessions.chargingSessionId, sessionId));
  if (viaGuest == null) return null;
  await linkTerminalSession(viaGuest.txn.guestSessionId ?? -1, sessionId);
  return { ...viaGuest.txn, sessionId };
}

/**
 * Captures the final cost of an ended session at the terminal (C24.FR.10):
 * the final cost capped at the authorized amount (never above, layer 1 of
 * P11; the adapter and the CHECK are the others). A final cost of 0 voids.
 * `capture_requested` is written before the call (P4); an unknown outcome
 * stays there and the reconciliation retries with the same key; a refused
 * capture records a failed payment.
 */
export async function settleTerminalSession(
  sessionId: string,
  ctx: PaymentContext,
): Promise<TerminalSettlementOutcome> {
  const txn = await terminalTransactionOfSession(sessionId);
  if (txn == null) return { kind: 'none' };
  if (txn.state === 'captured') {
    return {
      kind: 'captured',
      transaction: txn,
      capturedCents: txn.capturedCents ?? 0,
      paymentRecordId: txn.paymentRecordId ?? 0,
    };
  }
  const released = RELEASED_STATES.includes(txn.state);
  if (txn.state !== 'authorized' && txn.state !== 'capture_requested' && !released) {
    return { kind: 'none' };
  }
  const [session] = await db
    .select({
      status: chargingSessions.status,
      finalCostCents: chargingSessions.finalCostCents,
      currency: chargingSessions.currency,
    })
    .from(chargingSessions)
    .where(eq(chargingSessions.id, sessionId));
  if (session == null) return { kind: 'none' };
  if (session.status === 'active') return { kind: 'not_ended' };
  const cost = Math.max(session.finalCostCents ?? 0, 0);
  if (released) {
    // The hold was released (or never placed) while the session charged: a
    // session with a cost is not paid.
    return cost > 0 ? recordUncollected(txn, sessionId, 'hold_released', ctx) : { kind: 'none' };
  }
  if (session.currency.toUpperCase() !== txn.currency) {
    ctx.logger.error(
      { sessionId, terminalTransactionId: txn.id },
      'Session currency differs from the terminal hold; releasing the hold uncollected',
    );
    const voided = await voidTerminalTransaction(txn.id, 'currency_mismatch', ctx);
    return cost > 0
      ? recordUncollected(voided.transaction ?? txn, sessionId, 'currency_mismatch', ctx)
      : { kind: 'voided', transaction: voided.transaction };
  }
  const authorized = txn.authorizedCents ?? 0;
  const amount = Math.min(cost, authorized);
  if (amount <= 0) {
    const { transaction, noAnswer } = await voidTerminalTransaction(txn.id, 'no_cost', ctx);
    return { kind: 'voided', transaction, ...(noAnswer === true ? { noAnswer } : {}) };
  }
  const now = new Date();
  const [claimed] = await db
    .update(paymentTerminalTransactions)
    .set({
      state: 'capture_requested',
      // Since when there is no answer: a repeat keeps the first time (payment-watch.ts).
      pendingOperationAt: sql`CASE WHEN ${paymentTerminalTransactions.state} = 'capture_requested'
        THEN ${paymentTerminalTransactions.pendingOperationAt} ELSE ${now.toISOString()}::timestamptz END`,
      updatedAt: now,
      sessionId,
    })
    .where(
      and(
        eq(paymentTerminalTransactions.id, txn.id),
        inArray(paymentTerminalTransactions.state, ['authorized', 'capture_requested']),
      ),
    )
    .returning();
  if (claimed != null) announceTerminalTransactionChange(claimed);
  if (claimed?.providerTxnRef == null) return { kind: 'none' };
  const ref = claimed.providerTxnRef;
  const provider = await providerOf(ctx, claimed.provider);
  if (provider == null) {
    ctx.logger.error(
      { terminalTransactionId: txn.id },
      'Terminal capture without a configured provider; retried',
    );
    return { kind: 'pending', transaction: claimed };
  }
  try {
    const result = await provider.capture(ref, amount, terminalCaptureKey(ref));
    if (result.state !== 'captured') {
      return { kind: 'pending', transaction: claimed };
    }
    const capturedCents = Math.min(result.capturedCents ?? amount, amount);
    const done = await finishCapture(claimed, capturedCents, result.receiptUrl, ctx);
    if (done == null) return { kind: 'none' };
    return {
      kind: 'captured',
      transaction: done,
      capturedCents,
      paymentRecordId: done.paymentRecordId ?? 0,
    };
  } catch (err: unknown) {
    if (callErrorOutcome(err) === 'unknown') {
      ctx.logger.warn(
        { err, terminalTransactionId: txn.id },
        'Terminal capture outcome unknown; retried with the same key',
      );
      return {
        kind: 'pending',
        transaction: claimed,
        ...(isNoAnswer(err) ? { noAnswer: true as const } : {}),
      };
    }
    const kind = err instanceof TerminalProviderError ? err.kind : 'refused';
    const reason = `capture_${kind}`;
    const failed = await inPaymentTransaction(ctx, async (tx, ctx) => {
      const record = await recordTerminalCapture(
        {
          sessionId,
          driverId: null,
          provider: claimed.provider,
          providerTxnRef: ref,
          currency: claimed.currency,
          authorizedCents: authorized,
          capturedCents: 0,
          status: 'failed',
          failureReason: reason,
        },
        ctx,
        tx,
      );
      const [row] = await tx
        .update(paymentTerminalTransactions)
        .set({
          state: 'failed',
          failureReason: reason,
          paymentRecordId: record.id,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(paymentTerminalTransactions.id, txn.id),
            eq(paymentTerminalTransactions.state, 'capture_requested'),
          ),
        )
        .returning();
      if (row != null) announceTerminalTransactionChange(row);
      return row ?? null;
    });
    ctx.logger.error({ terminalTransactionId: txn.id, kind }, 'Terminal capture refused');
    return { kind: 'failed', transaction: failed, reason };
  }
}

/** States in which a terminal transaction holds no money any more, or never did. */
const RELEASED_STATES: readonly TerminalTransaction['state'][] = [
  'void_requested',
  'voided',
  'expired',
  'failed',
  'declined',
];

/** A session with a cost whose terminal hold is gone: a failed payment an operator sees. */
async function recordUncollected(
  txn: TerminalTransaction,
  sessionId: string,
  reason: string,
  ctx: PaymentContext,
): Promise<TerminalSettlementOutcome> {
  const failureReason = txn.state === 'failed' ? (txn.failureReason ?? reason) : reason;
  const record = await recordTerminalCapture(
    {
      sessionId,
      driverId: null,
      provider: txn.provider,
      providerTxnRef: txn.providerTxnRef,
      currency: txn.currency,
      authorizedCents: txn.authorizedCents ?? 0,
      capturedCents: 0,
      status: 'failed',
      failureReason,
    },
    ctx,
  );
  if (record.created) {
    ctx.logger.error(
      { sessionId, terminalTransactionId: txn.id, state: txn.state, reason: failureReason },
      'Session ended with a cost and no terminal hold; uncollected',
    );
  }
  return { kind: 'failed', transaction: txn, reason: failureReason };
}

/** Records a confirmed capture: the payment record and the row, in one transaction. */
async function finishCapture(
  row: TerminalTransaction,
  capturedCents: number,
  receiptUrl: string | null,
  ctx: PaymentContext,
): Promise<TerminalTransaction | null> {
  if (row.providerTxnRef == null || row.authorizedCents == null) return null;
  const ref = row.providerTxnRef;
  const authorized = row.authorizedCents;
  return inPaymentTransaction(ctx, async (tx, ctx) => {
    const record = await recordTerminalCapture(
      {
        sessionId: row.sessionId,
        driverId: null,
        provider: row.provider,
        providerTxnRef: ref,
        currency: row.currency,
        authorizedCents: authorized,
        capturedCents: Math.min(capturedCents, authorized),
        status: 'captured',
      },
      ctx,
      tx,
    );
    const now = new Date();
    const [done] = await tx
      .update(paymentTerminalTransactions)
      .set({
        state: 'captured',
        capturedCents: Math.min(capturedCents, authorized),
        capturedAt: now,
        paymentRecordId: record.id,
        ...(receiptUrl != null ? { receiptUrl } : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(paymentTerminalTransactions.id, row.id),
          eq(paymentTerminalTransactions.state, 'capture_requested'),
        ),
      )
      .returning();
    if (done != null) announceTerminalTransactionChange(done);
    return done ?? null;
  });
}

// ---------------------------------------------------------------------------
// Refunds (from refunds.ts, the record locked by the caller)
// ---------------------------------------------------------------------------

/**
 * Refunds of a terminal capture go through the terminal provider (owner
 * decision 7), with the rules of every other refund (`refunds.ts`). A terminal
 * provider cannot be asked for its refunds: they are reported by webhook.
 */
export async function terminalRefundSource(
  tx: Tx,
  locked: PaymentRecord,
  ctx: PaymentContext,
): Promise<RefundSource> {
  const id = locked.provider ?? '';
  const provider = await providerOf(ctx, id);
  if (provider == null) throw new PaymentProviderNotConfiguredError(id);
  return {
    async refund({ paymentId, amountCents, idempotencyKey }) {
      if (amountCents == null) throw new PaymentValidationError('amountCents is required');
      const { refundRef, state } = await provider.refund(paymentId, amountCents, idempotencyKey);
      return state === 'pending'
        ? { state, operationRef: refundRef }
        : { state, refundId: refundRef, amountCents };
    },
    recorded: (record) => showTerminalRefunds(tx, record),
  };
}

/** The refunds of a payment on its terminal transaction, in the caller's transaction. */
export async function showTerminalRefunds(tx: Tx, record: PaymentRecord): Promise<void> {
  const pending = record.providerRefunds.filter((r) => r.state === 'pending').at(-1);
  const refunded = record.refundedAmountCents;
  const [txn] = await tx
    .update(paymentTerminalTransactions)
    .set({
      refundedCents: sql`LEAST(${refunded}::int, COALESCE(${paymentTerminalTransactions.capturedCents}, 0))`,
      state:
        record.status === 'refunded'
          ? 'refunded'
          : pending != null
            ? 'refund_pending'
            : refunded > 0
              ? 'partially_refunded'
              : 'captured',
      ...(pending != null
        ? {
            pendingOperationRef: pending.refundId,
            pendingOperationAt: new Date(pending.requestedAt),
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentTerminalTransactions.paymentRecordId, record.id),
        inArray(paymentTerminalTransactions.state, [
          'captured',
          'refund_pending',
          'partially_refunded',
          'refunded',
        ]),
      ),
    )
    .returning();
  if (txn != null) announceTerminalTransactionChange(txn);
}

/** Operators are told of a capture without an answer after a day (payment-watch.ts). */
const REFUND_WAITS_FOR_CAPTURE_MS = 24 * 3_600_000;

/** A refund the provider reports: merged into the refunds of the payment. */
async function applyTerminalRefundEvent(
  provider: TerminalProviderId,
  event: TerminalEvent,
  ctx: PaymentContext,
): Promise<UnansweredTerminal | null> {
  if (event.refund == null || event.providerTxnRef == null) return null;
  const [txn] = await db
    .select({
      id: paymentTerminalTransactions.id,
      sessionId: paymentTerminalTransactions.sessionId,
      currency: paymentTerminalTransactions.currency,
      paymentRecordId: paymentTerminalTransactions.paymentRecordId,
      state: paymentTerminalTransactions.state,
      pendingOperationAt: paymentTerminalTransactions.pendingOperationAt,
      authorizedAt: paymentTerminalTransactions.authorizedAt,
    })
    .from(paymentTerminalTransactions)
    .where(
      and(
        eq(paymentTerminalTransactions.provider, provider),
        eq(paymentTerminalTransactions.providerTxnRef, event.providerTxnRef),
      ),
    );
  if (txn?.paymentRecordId == null) {
    if (txn?.state !== 'authorized' && txn?.state !== 'capture_requested') return null;
    // Refunded, so it was captured, and the answer of the capture is still open.
    // The event is forgotten and delivered again: nobody can be asked later. Not
    // for ever, since a provider can hold back its other events meanwhile.
    const since = txn.pendingOperationAt ?? txn.authorizedAt;
    if (since == null || Date.now() - since.getTime() > REFUND_WAITS_FOR_CAPTURE_MS) {
      ctx.logger.error(
        { providerTxnRef: event.providerTxnRef, refundRef: event.refund.refundRef },
        'Refund of a terminal payment whose capture has no answer; check it at the provider',
      );
      return {
        transactionId: txn.id,
        sessionId: txn.sessionId,
        amountCents: event.refund.amountCents,
        currency: txn.currency,
      };
    }
    throw new PaymentProviderUnavailableError(
      'The capture of the refunded terminal payment is not confirmed yet',
    );
  }
  const { refundRef, amountCents, state } = event.refund;
  await recordReportedRefund(
    txn.paymentRecordId,
    { refundId: refundRef, paymentId: event.providerTxnRef, amountCents, state },
    ctx,
  );
  return null;
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export interface AppliedTerminalEvent {
  eventId: string;
  kind: TerminalEvent['kind'];
  /** A refund of a payment whose capture has no answer: the caller tells operators. */
  unknownRefund?: UnansweredTerminal;
  /** Set for transaction events. */
  applied?: AppliedTerminalResult;
  /** Set for device events: the caller records the status (service, audit). */
  device?: {
    providerDeviceId: string;
    online: boolean | null;
    lastSeenAt: Date | null;
    iccid: string | null;
  };
}

export interface TerminalWebhookResult {
  applied: AppliedTerminalEvent[];
  duplicates: number;
}

/** The dedupe and lock key of a terminal provider's events in `webhook_events`. */
export function terminalWebhookProvider(provider: TerminalProviderId): string {
  return `terminal:${provider}`;
}

/**
 * Verifies and applies a terminal provider's webhook body. The signature is
 * checked by the adapter (HMAC over the raw body, five-minute tolerance);
 * each event is claimed once in `webhook_events` under its advisory lock
 * (security case 100). A money state change is never taken from the event
 * alone: with `stateLookup` the transaction is read back from the provider
 * first. Throws WebhookNotConfiguredError without a configured provider and
 * TerminalProviderError('auth') for a bad signature.
 */
export async function ingestTerminalWebhook(
  providerId: TerminalProviderId,
  rawBody: Buffer,
  headers: Record<string, string | undefined>,
  callerCtx: PaymentContext,
): Promise<TerminalWebhookResult> {
  const ctx: PaymentContext = {
    ...callerCtx,
    actor: { actor: 'system', actorLabel: `terminal-webhook:${providerId}` },
  };
  const provider = await terminalRegistry(ctx).getProvider(providerId);
  if (provider == null) throw new WebhookNotConfiguredError(terminalWebhookProvider(providerId));
  const events = provider.verifyWebhook(rawBody, headers);
  const lockProvider = terminalWebhookProvider(providerId);
  const applied: AppliedTerminalEvent[] = [];
  let duplicates = 0;
  for (const event of events) {
    const thisEvent = and(
      eq(webhookEvents.provider, lockProvider),
      eq(webhookEvents.eventId, event.eventId),
    );
    const outcome = await withWebhookEventLock(lockProvider, event.eventId, async () => {
      const inserted = await db
        .insert(webhookEvents)
        .values({
          provider: lockProvider,
          eventId: event.eventId,
          eventType: event.kind,
          processedAt: null,
        })
        .onConflictDoNothing()
        .returning({ eventId: webhookEvents.eventId });
      if (inserted.length === 0) {
        const [row] = await db
          .select({ processedAt: webhookEvents.processedAt })
          .from(webhookEvents)
          .where(thisEvent);
        if (row?.processedAt != null) return null;
      }
      let result: AppliedTerminalEvent;
      try {
        result = await applyTerminalEvent(providerId, provider, event, ctx);
      } catch (err) {
        await db.delete(webhookEvents).where(thisEvent);
        throw err;
      }
      await db.update(webhookEvents).set({ processedAt: new Date() }).where(thisEvent);
      return result;
    });
    if (outcome == null) duplicates++;
    else applied.push(outcome);
  }
  return { applied, duplicates };
}

async function applyTerminalEvent(
  providerId: TerminalProviderId,
  provider: PaymentTerminalProvider,
  event: TerminalEvent,
  ctx: PaymentContext,
): Promise<AppliedTerminalEvent> {
  if (event.kind === 'device_status') {
    if (event.providerDeviceId == null || event.device == null)
      return { eventId: event.eventId, kind: event.kind };
    return {
      eventId: event.eventId,
      kind: event.kind,
      device: { providerDeviceId: event.providerDeviceId, ...event.device },
    };
  }
  if (event.kind === 'refund') {
    const unknownRefund = await applyTerminalRefundEvent(providerId, event, ctx);
    return {
      eventId: event.eventId,
      kind: event.kind,
      ...(unknownRefund != null ? { unknownRefund } : {}),
    };
  }
  if (event.txn == null) return { eventId: event.eventId, kind: event.kind };
  const ref = event.txn.providerTxnRef;
  const [row] = await db
    .select()
    .from(paymentTerminalTransactions)
    .where(
      and(
        eq(paymentTerminalTransactions.provider, providerId),
        or(
          eq(paymentTerminalTransactions.providerTxnRef, ref),
          event.reference != null
            ? and(
                eq(paymentTerminalTransactions.id, event.reference),
                isNull(paymentTerminalTransactions.providerTxnRef),
              )
            : sql`false`,
        ),
      ),
    );
  if (row == null) {
    // A hold the CSMS did not start (or no longer tracks): never charged
    // through the CSMS. An authorized one is voided so the card is released.
    if (event.txn.state === 'authorized') await voidAtProvider(providerId, ref, ctx);
    ctx.logger.warn({ provider: providerId }, 'Terminal event for an unknown transaction');
    return { eventId: event.eventId, kind: event.kind };
  }
  let result = event.txn;
  if (provider.capabilities.stateLookup) {
    const confirmed = await provider.getTransaction(ref);
    if (confirmed == null) {
      ctx.logger.warn(
        { terminalTransactionId: row.id },
        'Terminal event not confirmed by the provider; ignored',
      );
      return { eventId: event.eventId, kind: event.kind };
    }
    result = confirmed;
  }
  return {
    eventId: event.eventId,
    kind: event.kind,
    applied: await applyTerminalTxnResult(row.id, result, ctx),
  };
}

// ---------------------------------------------------------------------------
// Reconciliation (worker, P4 sweeper)
// ---------------------------------------------------------------------------

export interface TerminalReconcileResult {
  lookedUp: number;
  voided: number;
  settled: number;
  /** Sessions settled (or found uncollected) now: the caller finishes their guest sessions (completion, receipt). */
  settledSessionIds: string[];
  errors: number;
}

/**
 * Resolves terminal transactions a lost answer, webhook or process left in
 * an intermediate state: a start past its expiry is looked up (or replayed
 * with its key) and voided, a stale capture or void is retried with its key,
 * a hold whose charging never started is voided, and an ended session whose
 * hold is still authorized is settled. Fail-open per row (warn).
 */
export async function reconcileTerminalTransactions(
  ctx: PaymentContext,
  now: Date = new Date(),
): Promise<TerminalReconcileResult> {
  const out: TerminalReconcileResult = {
    lookedUp: 0,
    voided: 0,
    settled: 0,
    settledSessionIds: [],
    errors: 0,
  };
  const stale = new Date(now.getTime() - TERMINAL_CLAIM_STALE_MS);
  const outages = new Outages();
  // The longest untouched first; one that was tried without an answer goes to the
  // back, so a provider that is down does not get the same payments every run.
  for (const row of await staleTransactions(stale)) {
    if (outages.isDown(row.txn.provider)) continue;
    const noAnswer = await reconcileTransaction(row, now, out, ctx);
    outages.record(row.txn.provider, !noAnswer);
    if (noAnswer) await touchTransaction(row.txn.id);
  }
  return out;
}

/** Transactions read in a run; more than are open at once, sessions that charge included. */
const RECONCILE_LIMIT = 5000;

async function touchTransaction(id: string): Promise<void> {
  const touched = await db
    .update(paymentTerminalTransactions)
    .set({ updatedAt: new Date() })
    .where(eq(paymentTerminalTransactions.id, id))
    .returning(terminalNoticeColumns());
  for (const row of touched) announceTerminalTransactionChange(row);
}

function staleTransactions(stale: Date) {
  return db
    .select({
      txn: paymentTerminalTransactions,
      deviceId: paymentTerminals.providerDeviceId,
      guestStatus: guestSessions.status,
      sessionStatus: chargingSessions.status,
      sessionEndedAt: chargingSessions.endedAt,
    })
    .from(paymentTerminalTransactions)
    .innerJoin(
      paymentTerminals,
      eq(paymentTerminals.id, paymentTerminalTransactions.paymentTerminalId),
    )
    .leftJoin(guestSessions, eq(guestSessions.id, paymentTerminalTransactions.guestSessionId))
    .leftJoin(chargingSessions, eq(chargingSessions.id, paymentTerminalTransactions.sessionId))
    .where(
      and(
        inArray(paymentTerminalTransactions.state, [
          'requested',
          'presenting',
          'authorized',
          'capture_requested',
          'void_requested',
        ]),
        lt(paymentTerminalTransactions.updatedAt, stale),
      ),
    )
    .orderBy(asc(paymentTerminalTransactions.updatedAt), asc(paymentTerminalTransactions.id))
    .limit(RECONCILE_LIMIT);
}

/** Returns whether the provider did not answer. */
async function reconcileTransaction(
  row: Awaited<ReturnType<typeof staleTransactions>>[number],
  now: Date,
  out: TerminalReconcileResult,
  ctx: PaymentContext,
): Promise<boolean> {
  const { txn, deviceId, guestStatus, sessionStatus, sessionEndedAt } = row;
  try {
    if (txn.state === 'requested' || txn.state === 'presenting') {
      if (txn.expiresAt > now) return false;
      out.lookedUp++;
      const provider = await providerOf(ctx, txn.provider);
      if (provider != null && txn.providerTxnRef == null && deviceId != null) {
        // The start never answered: replay it with its key to learn the reference.
        try {
          const replay = await provider.startPayment({
            providerDeviceId: deviceId,
            amountCents: txn.requestedCents,
            currency: txn.currency,
            idempotencyKey: terminalAuthKey(txn.id),
            reference: txn.id,
            timeoutSeconds: PAYMENT_TERMINAL_CARD_TIMEOUT_SECONDS,
            evseChoices: txn.offeredEvses ?? [],
          });
          await db
            .update(paymentTerminalTransactions)
            .set({ providerTxnRef: replay.providerTxnRef, updatedAt: now })
            .where(
              and(
                eq(paymentTerminalTransactions.id, txn.id),
                isNull(paymentTerminalTransactions.providerTxnRef),
              ),
            );
          announceTerminalTransactionChange(txn);
        } catch (err: unknown) {
          ctx.logger.warn({ err, terminalTransactionId: txn.id }, 'Terminal start replay failed');
        }
      }
      // The driver has gone: whatever the provider holds is released.
      const voided = await voidTerminalTransaction(txn.id, 'start_expired', ctx);
      if (voided.transition === 'voided' || voided.transition === 'expired') out.voided++;
      return voided.noAnswer === true;
    } else if (txn.state === 'authorized') {
      const ended = sessionStatus != null && sessionStatus !== 'active';
      if (txn.sessionId != null && ended) {
        if (
          sessionEndedAt != null &&
          now.getTime() - sessionEndedAt.getTime() < TERMINAL_ENDED_SETTLE_DELAY_MS
        )
          return false;
        const settled = await settleTerminalSession(txn.sessionId, ctx);
        if (settled.kind === 'captured' || settled.kind === 'voided') {
          out.settled++;
          out.settledSessionIds.push(txn.sessionId);
        } else if (settled.kind === 'failed') out.settledSessionIds.push(txn.sessionId);
        return 'noAnswer' in settled && settled.noAnswer;
      }
      const unstarted =
        txn.guestSessionId == null
          ? txn.authorizedAt != null &&
            now.getTime() - txn.authorizedAt.getTime() > TERMINAL_UNSTARTED_HOLD_MS
          : txn.sessionId == null && (guestStatus === 'expired' || guestStatus === 'failed');
      if (unstarted) {
        const voided = await voidTerminalTransaction(txn.id, 'charging_not_started', ctx);
        if (voided.transition === 'voided') out.voided++;
        return voided.noAnswer === true;
      }
    } else if (txn.state === 'capture_requested' && txn.sessionId != null) {
      const settled = await settleTerminalSession(txn.sessionId, ctx);
      if (settled.kind === 'captured') {
        out.settled++;
        out.settledSessionIds.push(txn.sessionId);
      } else if (settled.kind === 'failed') out.settledSessionIds.push(txn.sessionId);
      return settled.kind === 'pending' && settled.noAnswer === true;
    } else if (txn.state === 'void_requested') {
      const voided = await voidTerminalTransaction(txn.id, txn.failureReason ?? 'void_retry', ctx);
      if (voided.transition === 'voided') out.voided++;
      return voided.noAnswer === true;
    }
  } catch (err: unknown) {
    out.errors++;
    ctx.logger.warn(
      { err, terminalTransactionId: txn.id },
      'Terminal transaction reconciliation failed',
    );
  }
  return false;
}

/** The states in which a person can still void a terminal payment. */
export const VOIDABLE_TERMINAL_STATES = ['requested', 'presenting', 'authorized'] as const;

/** True while a terminal payment is open and not being settled (the operator void button). */
export function isVoidable(txn: Pick<TerminalTransaction, 'state'>): boolean {
  return (VOIDABLE_TERMINAL_STATES as readonly string[]).includes(txn.state);
}

/** The open transactions of a terminal that hold money now (for a deactivation warning). */
export async function openTerminalHolds(terminalId: string): Promise<number> {
  const rows = await db
    .select({ id: paymentTerminalTransactions.id })
    .from(paymentTerminalTransactions)
    .where(
      and(
        eq(paymentTerminalTransactions.paymentTerminalId, terminalId),
        inArray(paymentTerminalTransactions.state, ['authorized', 'capture_requested']),
        isNotNull(paymentTerminalTransactions.providerTxnRef),
      ),
    );
  return rows.length;
}

/** The columns a terminal payment refresh notice names (read at call time, not at import). */
function terminalNoticeColumns(): {
  id: typeof paymentTerminalTransactions.id;
  paymentTerminalId: typeof paymentTerminalTransactions.paymentTerminalId;
  siteId: typeof paymentTerminalTransactions.siteId;
} {
  return {
    id: paymentTerminalTransactions.id,
    paymentTerminalId: paymentTerminalTransactions.paymentTerminalId,
    siteId: paymentTerminalTransactions.siteId,
  };
}

/**
 * Refreshes the payments list of the transaction's terminal in the operator
 * dashboard (`paymentTerminal.transactionChanged`, paymentTerminals:read and
 * payments:read), site-scoped by the site stamped on the transaction (the
 * scope of the list route). Ids only: no amount, card or reason. Inside a
 * transaction it waits for the commit.
 */
export function announceTerminalTransactionChange(txn: {
  paymentTerminalId: string;
  siteId: string | null;
}): void {
  announceCsmsEvent(`paymentTerminal:${txn.paymentTerminalId}`, {
    eventType: 'paymentTerminal.transactionChanged',
    terminalId: txn.paymentTerminalId,
    siteId: txn.siteId,
    stationId: null,
    sessionId: null,
  });
}
