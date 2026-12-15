// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { randomUuidV4 } from '@evtivity/lib/uuid';
import { SUPPORTED_CURRENCIES, parseMajorInputToCents } from '@evtivity/lib/currency';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { DecimalInput } from '@/components/ui/decimal-input';
import { DetailPage } from '@/components/ui/detail-page';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { DriverCombobox } from '@/components/driver-combobox';
import { FleetCombobox, type FleetSelection } from '@/components/fleet-combobox';
import { useCreatedToast } from '@/components/saved-message';
import { toDatetimeLocal } from '@/components/invoices/RecordPaymentDialog';
import { receivedPaymentPath } from '@/components/invoices/InvoicePaymentsCard';
import { RECORDABLE_PAYMENT_METHODS } from '@/components/invoices/payment-labels';
import { InvoiceCombobox, type PayableInvoice } from '@/components/payments/invoice-combobox';
import { isPayerMismatch } from '@/components/payments/received-payment-types';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { formatCents } from '@/lib/formatting';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

const REFERENCE_MAX = 200;
const NOTE_MAX = 500;
const MAX_CENTS = 2_147_483_647;

type PayerType = 'none' | 'driver' | 'fleet';

interface AllocationDraft {
  key: number;
  invoice: PayableInvoice | null;
  amount: string;
}

/** Records money that arrived and, optionally, assigns parts of it to open invoices. */
export function ReceivedPaymentNew(): React.JSX.Element {
  const canRecord = useHasCompanyWidePermission('payments:write');
  if (!canRecord) return <Navigate replace to="/payments" />;
  return <ReceivedPaymentForm />;
}

function ReceivedPaymentForm(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const createdToast = useCreatedToast();
  const company = useCompanyCurrency();
  const canPickDriver = useHasPermission('drivers:read');
  const canPickFleet = useHasPermission('fleets:read');
  // Allocations name invoices, so the API asks for invoices:read too.
  const canAllocate = useHasPermission('invoices:read');

  // One id for this page: a retry after a failure or a lost reply records the payment once.
  const [requestId] = useState(() => randomUuidV4());
  const [amount, setAmount] = useState('');
  const [currencyChoice, setCurrencyChoice] = useState<string | null>(null);
  const [receivedAt, setReceivedAt] = useState(() => toDatetimeLocal(new Date()));
  const [method, setMethod] = useState<string>('bank_transfer');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [payerType, setPayerType] = useState<PayerType>('none');
  const [driver, setDriver] = useState<{ id: string; name: string } | null>(null);
  const [fleet, setFleet] = useState<FleetSelection | null>(null);
  const [allocations, setAllocations] = useState<AllocationDraft[]>([]);
  const [nextKey, setNextKey] = useState(1);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const currency = currencyChoice ?? company.currency ?? 'USD';
  const currencies: readonly string[] = (SUPPORTED_CURRENCIES as readonly string[]).includes(
    currency,
  )
    ? SUPPORTED_CURRENCIES
    : [currency, ...SUPPORTED_CURRENCIES];
  const amountCents = parseMajorInputToCents(amount);
  // The invoices the user confirmed another payer's money settles (review PP-L1 of
  // beta.2): set from the rows shown when ticked, cleared when the payer or a row changes.
  const [confirmedInvoiceIds, setConfirmedInvoiceIds] = useState<string[] | null>(null);

  const create = useMutation({
    mutationFn: () => {
      const trimmedReference = reference.trim();
      const trimmedNote = note.trim();
      return api.post<{ id: string }>('/v1/received-payments', {
        requestId,
        amountCents,
        currency,
        receivedAt: new Date(receivedAt).toISOString(),
        method,
        ...(trimmedReference !== '' ? { reference: trimmedReference } : {}),
        ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
        ...(payerType === 'driver' && driver != null ? { payerDriverId: driver.id } : {}),
        ...(payerType === 'fleet' && fleet != null ? { payerFleetId: fleet.id } : {}),
        ...(allocations.length > 0
          ? {
              allocations: allocations.map((a) => ({
                invoiceId: a.invoice?.id ?? '',
                amountCents: parseMajorInputToCents(a.amount) ?? 0,
              })),
              ...(confirmedInvoiceIds != null && confirmedInvoiceIds.length > 0
                ? { confirmOtherPayerInvoiceIds: confirmedInvoiceIds }
                : {}),
            }
          : {}),
      });
    },
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['received-payments'] });
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
      void queryClient.invalidateQueries({ queryKey: ['finance'] });
      createdToast();
      void navigate(receivedPaymentPath(created.id));
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (amount === '') errors['amount'] = t('validation.required');
    else if (amountCents == null || amountCents < 1) {
      errors['amount'] = t('validation.min', { min: formatCents(1, currency) });
    } else if (amountCents > MAX_CENTS) errors['amount'] = t('validation.invalidNumber');
    if (receivedAt === '' || Number.isNaN(new Date(receivedAt).getTime())) {
      errors['receivedAt'] = t('validation.required');
    }
    if (reference.trim().length > REFERENCE_MAX) {
      errors['reference'] = t('validation.maxLength', { max: REFERENCE_MAX });
    }
    if (note.trim().length > NOTE_MAX) {
      errors['note'] = t('validation.maxLength', { max: NOTE_MAX });
    }
    if (payerType === 'driver' && driver == null) errors['payer'] = t('validation.selectRequired');
    if (payerType === 'fleet' && fleet == null) errors['payer'] = t('validation.selectRequired');
    let assigned = 0;
    for (const draft of allocations) {
      const cents = parseMajorInputToCents(draft.amount);
      if (draft.invoice == null) {
        errors[`invoice-${String(draft.key)}`] = t('finance.payments.allocationInvoiceRequired');
      }
      if (draft.amount === '') errors[`amount-${String(draft.key)}`] = t('validation.required');
      else if (cents == null || cents < 1) {
        errors[`amount-${String(draft.key)}`] = t('validation.min', {
          min: formatCents(1, currency),
        });
      } else if (draft.invoice != null && cents > draft.invoice.outstandingCents) {
        errors[`amount-${String(draft.key)}`] = t('finance.payments.allocationOverOutstanding', {
          amount: formatCents(draft.invoice.outstandingCents, currency),
        });
      }
      assigned += cents ?? 0;
    }
    if (amountCents != null && assigned > amountCents) {
      errors['allocations'] = t('finance.payments.allocationsOverAmount');
    }
    return errors;
  }
  const errors = getValidationErrors();
  const shown = hasSubmitted ? errors : {};

  function changed(): void {
    create.reset();
  }

  // A confirmation covers the payer and the invoices it was given for, nothing added later.
  function payerOrAllocationsChanged(): void {
    setConfirmedInvoiceIds(null);
    changed();
  }

  function updateAllocation(key: number, change: Partial<AllocationDraft>): void {
    setAllocations((list) => list.map((a) => (a.key === key ? { ...a, ...change } : a)));
    payerOrAllocationsChanged();
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0 || create.isPending) return;
    create.mutate();
  }

  const pickedInvoiceIds = allocations
    .map((a) => a.invoice?.id)
    .filter((id): id is string => id != null);

  return (
    <DetailPage backTo="/payments" title={t('finance.payments.newTitle')}>
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('finance.payments.paymentCard')}</CardTitle>
            <CardDescription>{t('finance.payments.paymentCardDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
              <FormField
                id="payment-amount"
                label={t('finance.payments.amount')}
                error={shown['amount'] != null ? shown['amount'] : undefined}
              >
                <DecimalInput
                  id="payment-amount"
                  value={amount}
                  decimalScale={2}
                  onChange={(value) => {
                    setAmount(value);
                    changed();
                  }}
                />
              </FormField>
              <FormField
                id="payment-currency"
                label={t('finance.payments.currency')}
                help={t('finance.payments.currencyHelp')}
              >
                <Select
                  id="payment-currency"
                  value={currency}
                  onChange={(e) => {
                    if (e.target.value !== currency) setAllocations([]);
                    setCurrencyChoice(e.target.value);
                    changed();
                  }}
                >
                  {currencies.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
              <FormField
                id="payment-date"
                label={t('finance.payments.receivedAt')}
                error={shown['receivedAt'] != null ? shown['receivedAt'] : undefined}
              >
                <DateTimeInput
                  id="payment-date"
                  value={receivedAt}
                  onChange={(value) => {
                    setReceivedAt(value);
                    changed();
                  }}
                  invalid={shown['receivedAt'] != null}
                />
              </FormField>
              <FormField id="payment-method" label={t('finance.payments.method')}>
                <Select
                  id="payment-method"
                  value={method}
                  onChange={(e) => {
                    setMethod(e.target.value);
                    changed();
                  }}
                >
                  {RECORDABLE_PAYMENT_METHODS.map((value) => (
                    <option key={value} value={value}>
                      {t(`finance.paymentMethods.${value}`)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <FormField
              id="payment-reference"
              label={t('finance.payments.reference')}
              error={shown['reference'] != null ? shown['reference'] : undefined}
            >
              <Input
                id="payment-reference"
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  changed();
                }}
              />
            </FormField>
            <FormField
              id="payment-note"
              label={t('finance.payments.note')}
              error={shown['note'] != null ? shown['note'] : undefined}
            >
              <Textarea
                id="payment-note"
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                  changed();
                }}
              />
            </FormField>
            {(canPickDriver || canPickFleet) && (
              <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
                <FormField
                  id="payment-payer-type"
                  label={t('finance.payments.payerType')}
                  help={t('finance.payments.payerHelp')}
                >
                  <Select
                    id="payment-payer-type"
                    value={payerType}
                    onChange={(e) => {
                      setPayerType(e.target.value as PayerType);
                      setDriver(null);
                      setFleet(null);
                      payerOrAllocationsChanged();
                    }}
                  >
                    <option value="none">{t('finance.payments.payerTypes.none')}</option>
                    {canPickDriver && (
                      <option value="driver">{t('finance.payments.payerTypes.driver')}</option>
                    )}
                    {canPickFleet && (
                      <option value="fleet">{t('finance.payments.payerTypes.fleet')}</option>
                    )}
                  </Select>
                </FormField>
                {payerType !== 'none' && (
                  <FormField
                    id="payment-payer"
                    label={t('finance.payments.payer')}
                    error={shown['payer']}
                  >
                    {payerType === 'driver' ? (
                      <DriverCombobox
                        id="payment-payer"
                        value={driver}
                        onSelect={(value) => {
                          setDriver(value);
                          payerOrAllocationsChanged();
                        }}
                      />
                    ) : (
                      <FleetCombobox
                        id="payment-payer"
                        value={fleet}
                        onSelect={(value) => {
                          setFleet(value);
                          payerOrAllocationsChanged();
                        }}
                      />
                    )}
                  </FormField>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {canAllocate && (
          <Card>
            <CardHeader>
              <CardTitle>{t('finance.payments.allocationsTitle')}</CardTitle>
              <CardDescription>
                {t('finance.payments.allocationsCreateDescription', { currency })}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {allocations.map((draft, index) => {
                const invoiceError = shown[`invoice-${String(draft.key)}`];
                const amountError = shown[`amount-${String(draft.key)}`];
                return (
                  <div
                    key={draft.key}
                    className="grid grid-cols-1 items-start gap-4 sm:grid-cols-[1fr_12rem_auto]"
                    data-testid={`allocation-${String(index)}`}
                  >
                    <FormField
                      id={`allocation-invoice-${String(draft.key)}`}
                      label={t('finance.payments.invoice')}
                      className="min-w-0"
                      help={
                        draft.invoice != null
                          ? t('finance.payments.outstanding', {
                              amount: formatCents(draft.invoice.outstandingCents, currency),
                            })
                          : undefined
                      }
                      error={invoiceError}
                    >
                      <InvoiceCombobox
                        id={`allocation-invoice-${String(draft.key)}`}
                        currency={currency}
                        value={draft.invoice?.id ?? ''}
                        valueLabel={draft.invoice?.invoiceNumber ?? null}
                        excludeIds={pickedInvoiceIds}
                        onChange={(_id, item) => {
                          updateAllocation(draft.key, { invoice: item });
                        }}
                      />
                    </FormField>
                    <FormField
                      id={`allocation-amount-${String(draft.key)}`}
                      label={t('finance.payments.allocationAmount')}
                      error={amountError != null ? amountError : undefined}
                    >
                      <DecimalInput
                        id={`allocation-amount-${String(draft.key)}`}
                        value={draft.amount}
                        decimalScale={2}
                        onChange={(value) => {
                          updateAllocation(draft.key, { amount: value });
                        }}
                      />
                    </FormField>
                    <div className="space-y-2 self-start sm:pt-8">
                      <RemoveIconButton
                        access="local"
                        title={t('finance.payments.removeAllocation')}
                        onClick={() => {
                          setAllocations((list) => list.filter((a) => a.key !== draft.key));
                          payerOrAllocationsChanged();
                        }}
                      />
                    </div>
                  </div>
                );
              })}
              {shown['allocations'] != null && <FieldError>{shown['allocations']}</FieldError>}
              <CreateButton
                access="local"
                variant="outline"
                label={t('finance.payments.addAllocation')}
                onClick={() => {
                  setAllocations((list) => [...list, { key: nextKey, invoice: null, amount: '' }]);
                  setNextKey((k) => k + 1);
                  payerOrAllocationsChanged();
                }}
              />
            </CardContent>
          </Card>
        )}

        {create.isError && <SaveError error={create.error} />}
        {(confirmedInvoiceIds != null || (create.isError && isPayerMismatch(create.error))) && (
          <CheckboxField
            id="payment-other-payer"
            label={t('finance.payments.confirmOtherPayer')}
            help={t('finance.payments.confirmOtherPayerHelp')}
            checked={confirmedInvoiceIds != null}
            onChange={(e) => {
              setConfirmedInvoiceIds(e.target.checked ? pickedInvoiceIds : null);
            }}
          />
        )}
        <div className="flex justify-end gap-2">
          <CancelButton
            onClick={() => {
              void navigate('/payments');
            }}
          />
          <CreateButton
            access="payments:write"
            label={t('finance.payments.recordPayment')}
            type="submit"
            pending={create.isPending}
          />
        </div>
      </form>
    </DetailPage>
  );
}
