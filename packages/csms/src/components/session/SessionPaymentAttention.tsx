// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EntityLink } from '@/components/entity-link';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { SettlePaymentRequest } from './SettlePaymentRequest';
import { useToast } from '@/components/ui/toast';
import { ApiError, api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { paymentFailureText } from '@/lib/payment-failure-text';
import { formatCents } from '@/lib/formatting';
import { formatDateTime } from '@/lib/timezone';

/** Why an operator has to act on a payment (`PAYMENT_ATTENTION_REASONS` in the API). */
export type PaymentAttentionReason =
  | 'no_answer'
  | 'not_confirmed'
  | 'hold_on_invoice'
  | 'hold_off_invoice'
  | 'hold_refused'
  | 'hold_after_session'
  | 'hold_open'
  | 'refund_returned'
  | 'refund_refused'
  | 'taken_refused'
  | 'refused'
  | 'rest_refused'
  | 'paid_twice'
  | 'paid_and_invoiced'
  | 'differs';

/** What the API says an operator can do with the payment now, amounts in cents. */
export interface PaymentAttention {
  reason: PaymentAttentionReason;
  /** What the payment provider said when it refused the request. */
  detail: string | null;
  captureCents: number | null;
  releaseCents: number | null;
  topUpCents: number | null;
  /** The amount of a request only an operator can answer: was it taken at the payment provider? */
  settleCents: number | null;
  /** Names that request in the answer. */
  settleRequestedAt?: string | null;
}

/** The request the payment provider has not answered yet. */
export interface OpenPaymentRequest {
  operation: 'capture' | 'cancel' | 'top_up' | 'refund' | 'check';
  requestedAt: string;
  /** False when the payment provider can no longer say what happened. */
  asksAgain: boolean;
  /** The account saved now does not have this payment. */
  notInAccount?: boolean;
}

export interface AttentionPayment {
  id: number;
  currency: string;
  preAuthAmountCents: number | null;
  openRequest?: OpenPaymentRequest | null;
  attention?: PaymentAttention | null;
}

interface ActedRecord {
  status: string;
  capturedAmountCents: number | null;
  pendingOperation?: string | null;
}

type Action = 'capture' | 'release' | 'topUp';

/** The provider did not answer: nobody knows yet whether the request was done. */
const NOT_CONFIRMED_CODES: ReadonlySet<unknown> = new Set([
  'PAYMENT_CAPTURE_NOT_CONFIRMED',
  'PAYMENT_TOP_UP_NOT_CONFIRMED',
]);

/** Somebody else was faster: the notice goes away with the new answer, so a message says it. */
const ALREADY_DONE_CODES: ReadonlySet<unknown> = new Set([
  'NO_PRE_AUTH',
  'PAYMENT_RECORD_NOT_RECOVERABLE',
]);

function errorCode(err: unknown): unknown {
  if (!(err instanceof ApiError) || typeof err.body !== 'object' || err.body == null) return null;
  return (err.body as { code?: unknown }).code ?? null;
}

/** The buttons for what is possible now, each with a confirmation that names the amount. */
function PaymentActionButtons({
  sessionId,
  payment,
  attention,
  costCents,
  embedded,
}: {
  sessionId: string;
  payment: AttentionPayment;
  attention: PaymentAttention;
  costCents: number;
  /** Beside another main button (Generate Invoice). */
  embedded: boolean;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('payments:write');
  const [asked, setAsked] = useState<Action | null>(null);
  const money = (cents: number): string => formatCents(cents, payment.currency);
  const open = payment.openRequest ?? null;

  const cents: Record<Action, number | null> = {
    capture: attention.captureCents,
    release: attention.releaseCents,
    topUp: attention.topUpCents,
  };
  const act = useMutation({
    mutationFn: (action: Action) =>
      action === 'topUp'
        ? api.post<ActedRecord>(`/v1/payments/${String(payment.id)}/retry-capture`, {})
        : api.post<ActedRecord>(`/v1/sessions/${sessionId}/capture`, {
            amountCents: action === 'capture' ? cents.capture : 0,
          }),
    onSuccess: (record, action) => {
      if (record.pendingOperation != null) {
        toast({
          variant: 'info',
          title: t('sessions.paymentAttention.notConfirmed'),
          description: t('sessions.paymentAttention.confirmsLater'),
        });
      } else if (record.status === 'cancelled') {
        toast({ variant: 'success', title: t('sessions.paymentAttention.released') });
      } else {
        toast({
          variant: 'success',
          title: t('sessions.paymentAttention.captured', {
            amount: money(
              action === 'topUp' ? (cents.topUp ?? 0) : (record.capturedAmountCents ?? 0),
            ),
          }),
        });
      }
    },
    onError: (err) => {
      if (ALREADY_DONE_CODES.has(errorCode(err))) {
        toast({ variant: 'warning', title: getErrorMessage(err, t) });
        return;
      }
      if (!NOT_CONFIRMED_CODES.has(errorCode(err))) return;
      toast({
        variant: 'warning',
        title: t('sessions.paymentAttention.notConfirmed'),
        description: getErrorMessage(err, t),
      });
    },
    // The amounts may have changed after a failure too.
    onSettled: () => {
      setAsked(null);
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
  });

  if (!canWrite) return null;
  const possible = (['capture', 'release', 'topUp'] as const).filter((a) => cents[a] != null);
  // Asking the open request again, or the refused rest: the same thing once more.
  const again = (action: Action): boolean => action === 'topUp' || open?.asksAgain === true;
  const label = (action: Action): string =>
    again(action)
      ? t('sessions.paymentAttention.tryAgain')
      : action === 'capture'
        ? t('sessions.paymentAttention.capture')
        : t('sessions.paymentAttention.release');

  /** One main button: the release stands back beside a capture, all of them beside an invoice. */
  const weight = (action: Action): 'outline' | 'default' =>
    embedded || (action === 'release' && possible.length > 1) ? 'outline' : 'default';

  const amount = asked == null ? 0 : (cents[asked] ?? 0);
  const holdCents = payment.preAuthAmountCents ?? 0;
  const description =
    asked === 'release'
      ? t('sessions.paymentAttention.releaseConfirm', { amount: money(amount) })
      : asked === 'topUp'
        ? t('sessions.paymentAttention.topUpConfirm', { amount: money(amount) })
        : t('sessions.paymentAttention.captureConfirm', { amount: money(amount) });
  const refused =
    act.isError &&
    !NOT_CONFIRMED_CODES.has(errorCode(act.error)) &&
    !ALREADY_DONE_CODES.has(errorCode(act.error));

  return (
    <>
      {possible.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {possible.map((action) => (
            <Button
              key={action}
              variant={weight(action)}
              disabled={act.isPending}
              onClick={() => {
                act.reset();
                setAsked(action);
              }}
            >
              {label(action)}
            </Button>
          ))}
        </div>
      )}
      {refused &&
        (errorCode(act.error) === 'PAYMENT_TOP_UP_FAILED' ? (
          <FieldError>{t('sessions.paymentAttention.topUpRefused')}</FieldError>
        ) : (
          <SaveError error={act.error} />
        ))}
      {/* The dialog keeps its own text color inside the colored notice. */}
      <div className="text-foreground">
        <ConfirmDialog
          open={asked != null}
          onOpenChange={(isOpen) => {
            if (!isOpen && !act.isPending) setAsked(null);
          }}
          variant="default"
          title={asked == null ? '' : label(asked)}
          description={description}
          confirmLabel={asked == null ? '' : label(asked)}
          isPending={act.isPending}
          onConfirm={() => {
            if (asked != null && !act.isPending) act.mutate(asked);
            return false;
          }}
        >
          {asked === 'capture' && holdCents > amount && (
            <p className="text-sm">
              {t('sessions.paymentAttention.captureEndsRest', {
                amount: money(holdCents - amount),
              })}
            </p>
          )}
          {asked === 'capture' && costCents > amount && (
            <p className="text-sm">
              {t('sessions.paymentAttention.captureLeaves', {
                cost: money(costCents),
                amount: money(costCents - amount),
              })}
            </p>
          )}
          {asked === 'release' && attention.reason !== 'hold_on_invoice' && costCents > 0 && (
            <p className="text-sm">
              {t('sessions.paymentAttention.releaseLoses', { cost: money(costCents) })}
            </p>
          )}
        </ConfirmDialog>
      </div>
    </>
  );
}

export interface SessionPaymentAttentionProps {
  /** Null for a reservation fee: it has no actions here. */
  sessionId: string | null;
  payment: AttentionPayment;
  /** What waits for the payment provider, in cents (`waitingCents`). */
  waitingCents: number;
  costCents: number;
  timezone: string;
  /** Inside the notice of what is owed: the reason and the buttons without a frame of their own. */
  embedded?: boolean;
  /** The query of the page that shows the payment; default the session's. */
  refreshKey?: readonly unknown[] | undefined;
  /** The invoice the session is on, which some of the notices speak of. */
  invoiceId?: string | null | undefined;
}

/** The notices that ask for the invoice of the session. */
const NAMES_INVOICE: ReadonlySet<PaymentAttentionReason> = new Set([
  'hold_on_invoice',
  'paid_twice',
  'paid_and_invoiced',
]);

/**
 * Why a payment needs an operator and what the operator can do: take or release the hold, or
 * charge the rest of the cost again. A request without an answer says so, also while EVtivity
 * still asks again on its own. Renders nothing for a payment that needs nobody.
 */
export function SessionPaymentAttention({
  sessionId,
  payment,
  waitingCents,
  costCents,
  timezone,
  embedded = false,
  refreshKey,
  invoiceId,
}: SessionPaymentAttentionProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const attention = payment.attention ?? null;
  const open = payment.openRequest ?? null;
  // A payment of an earlier release is looked up in the background: nothing to tell yet.
  if (attention == null && (open == null || open.operation === 'check')) return null;

  const notInAccount = open?.notInAccount === true;
  const reason = attention?.reason ?? 'no_answer';
  const text =
    reason !== 'no_answer'
      ? t(`sessions.paymentAttention.reason.${reason}`)
      : open?.asksAgain === false || open?.operation === 'check' || open == null
        ? attention?.settleCents != null
          ? t('sessions.paymentAttention.settleFirst')
          : t('sessions.paymentAttention.checkFirst')
        : t('sessions.paymentAttention.asksAgain');
  const title =
    waitingCents > 0
      ? t('sessions.paymentAttention.waitingAmount', {
          amount: formatCents(waitingCents, payment.currency),
        })
      : attention != null
        ? t('sessions.paymentAttention.needsYou')
        : t('sessions.paymentAttention.waiting');

  const body = (
    <>
      <p>{text}</p>
      {notInAccount && <p>{t('sessions.paymentAttention.notInAccount')}</p>}
      {attention?.detail != null && (
        <p>
          {t('sessions.paymentAttention.providerReason', {
            reason: paymentFailureText(attention.detail, t),
          })}
        </p>
      )}
      {attention != null && invoiceId != null && NAMES_INVOICE.has(reason) && (
        <EntityLink
          fallback={null}
          to={`/invoices/${invoiceId}`}
          className="text-link hover:underline"
        >
          {t('sessions.noPaymentReason.viewInvoice')}
        </EntityLink>
      )}
      {waitingCents > 0 && <p>{t('sessions.paymentAttention.doNotInvoice')}</p>}
      {open != null && (
        <p>
          {t('sessions.paymentAttention.openRequest')}:{' '}
          {t(`sessions.paymentAttention.operation.${open.operation}`)},{' '}
          {formatDateTime(open.requestedAt, timezone)}
        </p>
      )}
      {attention?.settleCents != null && attention.settleRequestedAt != null && (
        <SettlePaymentRequest
          paymentId={payment.id}
          currency={payment.currency}
          requestedAt={attention.settleRequestedAt}
          amountCents={attention.settleCents}
          notInAccount={notInAccount}
          recorded={reason === 'taken_refused'}
          refreshKey={refreshKey}
        />
      )}
      {attention != null && sessionId != null && (
        <PaymentActionButtons
          sessionId={sessionId}
          payment={payment}
          attention={attention}
          costCents={costCents}
          embedded={embedded}
        />
      )}
    </>
  );
  if (embedded) return <div className="space-y-2">{body}</div>;
  return (
    <Alert
      variant={attention == null ? 'info' : 'warning'}
      className="mb-4 items-start"
      data-testid="payment-attention"
    >
      {attention == null ? (
        <Info className="mt-0.5 h-4 w-4" aria-hidden="true" />
      ) : (
        <AlertTriangle className="mt-0.5 h-4 w-4" aria-hidden="true" />
      )}
      <div className="flex-1 space-y-2">
        <AlertTitle className="leading-snug">{title}</AlertTitle>
        <AlertDescription className="space-y-2">{body}</AlertDescription>
      </div>
    </Alert>
  );
}
