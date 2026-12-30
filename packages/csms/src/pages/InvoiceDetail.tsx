// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { Fragment, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { EntityLink } from '@/components/entity-link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CreditNoteButton } from '@/components/credit-note-button';
import { DownloadButton } from '@/components/download-button';
import { EmailButton } from '@/components/email-button';
import { MarkPaidButton } from '@/components/mark-paid-button';
import { RecordPaymentButton } from '@/components/record-payment-button';
import { PrintButton } from '@/components/print-button';
import { VoidButton } from '@/components/void-button';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { DriverInvoice } from '@/components/driver/DriverInvoicesTab';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { FormField } from '@/components/ui/form-field';
import { CollapsibleCard } from '@/components/ui/collapsible-card';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { Textarea } from '@/components/ui/textarea';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { downloadApiFile, fetchApiFile } from '@/lib/csv-download';
import { useHasPermission, useIsFleetUser } from '@/lib/auth';
import { invoiceDiscountTotals, isDiscountedLine, lineListNet } from '@/lib/invoice-discount';
import { getErrorMessage, isStateConflict } from '@/lib/error-message';
import { invoiceSendQuestion, invoiceSentToast, type InvoiceSendResult } from '@/lib/invoice-send';
import { printPdf } from '@/lib/print-pdf';
import { formatCents, formatTaxPercent } from '@/lib/formatting';
import { describeInvoiceLine } from '@/lib/invoice-lines';
import { formatPeriodMonth, groupLinesByDriver, readBillTo } from '@/lib/fleet-invoice';
import { sessionLabel } from '@/lib/session-label';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { dayOf, paymentDayError, paymentDayToIso } from '@/lib/payment-day';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { InvoiceComplianceNotice } from '@/components/invoices/InvoiceComplianceNotice';
import { EInvoiceCard, type EInvoiceNotApplicable } from '@/components/invoices/EInvoiceCard';
import type { InvoiceEInvoice } from '@/components/invoices/EInvoiceCard';
import { PaymentStateBadge } from '@/components/invoices/PaymentStateBadge';
import { RecordPaymentDialog } from '@/components/invoices/RecordPaymentDialog';
import { InvoicePaymentsCard } from '@/components/invoices/InvoicePaymentsCard';
import { InvoiceRefundsCard } from '@/components/invoices/InvoiceRefundsCard';
import { BilledSessionsCard } from '@/components/invoices/BilledSessionsCard';
import { invoicePaymentState } from '@evtivity/lib/invoice-payment-state';
import { driverInvoicesKey } from '@/lib/list-query-keys';

interface InvoiceRecord extends DriverInvoice {
  /** Fleet invoice (and its credit note): the billed fleet, period and bill-to snapshot. */
  fleetId?: string | null;
  /** A member invoice (and its credit note): addressed to the driver, billed on account of the fleet. */
  memberBilled?: boolean;
  periodStart?: string | null;
  periodEnd?: string | null;
  billTo?: Record<string, unknown> | null;
  sentAt?: string | null;
  overdueNoticeSentAt?: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  /** Sum of the payments allocated to the invoice. */
  amountPaidCents?: number;
  creditReason: string | null;
  metadata: Record<string, unknown> | null;
  updatedAt: string;
}

interface InvoiceLineItem {
  id: number;
  invoiceId: string;
  sessionId: string | null;
  sessionStationOcppId?: string | null;
  sessionStartedAt?: string | null;
  sessionEnergyWh?: number | null;
  description: string;
  quantity: string;
  unitPriceCents: number;
  /** Net amount (tax excluded). */
  totalCents: number;
  taxCents: number;
  /** Tax rate as a decimal fraction string ("0.19" is 19%). */
  taxRate: string;
  metadata: Record<string, unknown> | null;
  /** Net before the fleet discount; null when the line has none. */
  listNetCents?: number | null;
  discountCents?: number | null;
  discountKind?: 'percent' | 'fixed' | null;
  discountLabel?: string | null;
  createdAt: string;
}

interface InvoiceTaxBreakdownLine {
  taxRate: number;
  netCents: number;
  taxCents: number;
  grossCents: number;
}

interface InvoiceDriver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
}

/** The other side of a credit: the credited invoice, or the credit note that credited it. */
interface InvoiceReference {
  id: string;
  invoiceNumber: string;
  issuedAt: string | null;
  paidAt: string | null;
}

interface InvoiceDetailData {
  invoice: InvoiceRecord;
  lineItems: InvoiceLineItem[];
  driver: InvoiceDriver | null;
  fleet?: { id: string; name: string } | null;
  /** A fleet invoice: the email addresses Send goes to. */
  fleetBillingContacts?: string[] | null;
  taxBreakdown: InvoiceTaxBreakdownLine[];
  creditedInvoice: InvoiceReference | null;
  creditNote: InvoiceReference | null;
  /** What the issued invoice lacks of the content German VAT law asks for. */
  complianceProblems?: string[];
  /** The e-invoice decided at issue; null for none. */
  einvoice?: InvoiceEInvoice | null;
  einvoiceNotApplicable?: EInvoiceNotApplicable | null;
}

const CREDIT_REASON_MAX = 500;
const PAYMENT_REFERENCE_MAX = 200;

/** The invoice PDF to print, the same file as the Download button saves. */
async function fetchInvoicePdf(invoice: { id: string }): Promise<Blob> {
  const res = await fetchApiFile(`/v1/invoices/${invoice.id}/pdf`);
  // Typed by us, not by the response, so the file never opens as another type.
  return new Blob([await res.arrayBuffer()], { type: 'application/pdf' });
}

export function InvoiceDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const companyTimezone = useCompanyTimezone();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // Generate, void and resend need invoices:write, Mark Paid payments:write and a
  // credit note creditNotes:write, as their routes (the page itself needs invoices:read).
  const canWrite = useHasPermission('invoices:write');
  const canRecordPayment = useHasPermission('payments:write');
  const canWriteCreditNotes = useHasPermission('creditNotes:write');
  const canReadAudit = useHasPermission('audit:read');
  const canReadPayments = useHasPermission('payments:read');
  const canReadSessions = useHasPermission('sessions:read');
  // A fleet user reads its fleet invoices only: no session, driver or invoice list pages.
  const isFleetUser = useIsFleetUser();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [resendOpen, setResendOpen] = useState(false);
  const [paidOpen, setPaidOpen] = useState(false);
  const [paidAt, setPaidAt] = useState('');
  const [paymentReference, setPaymentReference] = useState('');
  const [paidSubmitted, setPaidSubmitted] = useState(false);
  const [creditOpen, setCreditOpen] = useState(false);
  const [creditReason, setCreditReason] = useState('');
  const [creditSubmitted, setCreditSubmitted] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);

  const { data, isLoading, error, refetch } = useQuery<InvoiceDetailData>({
    queryKey: ['invoices', id],
    queryFn: () => api.get<InvoiceDetailData>(`/v1/invoices/${id ?? ''}`),
    enabled: id != null,
  });

  const voidMutation = useMutation({
    mutationFn: () => api.patch(`/v1/invoices/${id ?? ''}/void`, {}),
    onSuccess: () => {
      toast({ variant: 'success', title: t('invoices.voidSuccess') });
      setVoidOpen(false);
      invalidateInvoice();
      invalidateMoney();
    },
    onError: (err: unknown) => {
      sayRefused(err, () => {
        setVoidOpen(false);
      });
    },
  });

  /** A refused action: the reason. When somebody else was first, the page reads again and says so. */
  function sayRefused(err: unknown, close: () => void): void {
    const changed = isStateConflict(err);
    if (changed) {
      close();
      invalidateMoney();
    }
    toast({
      variant: 'destructive',
      title: getErrorMessage(err, t),
      ...(changed ? { description: t('invoices.changedMeanwhile') } : {}),
    });
  }

  /** After a money change: the invoice, the invoice lists, the ledger and the finance figures. */
  function invalidateMoney(): void {
    void queryClient.invalidateQueries({ queryKey: ['invoices'] });
    void queryClient.invalidateQueries({ queryKey: ['received-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['finance'] });
  }

  function invalidateInvoice(): void {
    void queryClient.invalidateQueries({ queryKey: ['invoices', id] });
    if (data?.invoice.driverId != null) {
      void queryClient.invalidateQueries({ queryKey: driverInvoicesKey(data.invoice.driverId) });
    }
  }

  const markPaidMutation = useMutation({
    mutationFn: (body: { paidAt: string; reference?: string }) =>
      api.patch(`/v1/invoices/${id ?? ''}/paid`, body),
    onSuccess: () => {
      toast({ variant: 'success', title: t('invoices.markPaidSuccess') });
      setPaidOpen(false);
      invalidateInvoice();
      invalidateMoney();
    },
    onError: (err: unknown) => {
      sayRefused(err, () => {
        setPaidOpen(false);
      });
    },
  });

  const creditMutation = useMutation({
    mutationFn: (reason: string) =>
      api.post<{ invoice: { id: string } }>(`/v1/invoices/${id ?? ''}/credit-note`, { reason }),
    onSuccess: (result) => {
      toast({ variant: 'success', title: t('invoices.creditNoteSuccess') });
      setCreditOpen(false);
      // Every invoice query: the credited invoice, the new credit note, and the lists.
      invalidateMoney();
      invalidateInvoice();
      void navigate(`/invoices/${result.invoice.id}`);
    },
    onError: (err: unknown) => {
      // Somebody else was first: the page then names their credit note.
      sayRefused(err, () => {
        setCreditOpen(false);
      });
    },
  });

  const resendMutation = useMutation({
    mutationFn: () => api.post<InvoiceSendResult>(`/v1/invoices/${id ?? ''}/send`, {}),
    onSuccess: (sent) => {
      const creditNote = data?.invoice.kind === 'credit_note';
      const done = t(creditNote ? 'invoices.resendCreditNoteSuccess' : 'invoices.resendSuccess');
      toast(invoiceSentToast(sent, done, t));
      setResendOpen(false);
      invalidateInvoice();
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const requestedAction = searchParams.get('action');
  useEffect(() => {
    if (data == null || requestedAction == null) return;
    const inv = data.invoice;
    const creditNoteKind = inv.kind === 'credit_note';
    if (
      requestedAction === 'markPaid' &&
      canRecordPayment &&
      !creditNoteKind &&
      inv.status === 'issued'
    ) {
      setPaidAt(dayOf(new Date(), companyTimezone));
      setPaymentReference('');
      setPaidSubmitted(false);
      setPaidOpen(true);
    } else if (
      requestedAction === 'creditNote' &&
      canWriteCreditNotes &&
      !creditNoteKind &&
      (inv.status === 'issued' || inv.status === 'paid')
    ) {
      setCreditReason('');
      setCreditSubmitted(false);
      setCreditOpen(true);
    }
    const next = new URLSearchParams(searchParams);
    next.delete('action');
    setSearchParams(next, { replace: true });
  }, [data, requestedAction, canRecordPayment, canWriteCreditNotes, searchParams, setSearchParams]);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <LoadingLogo size="inline" />
      </div>
    );
  }

  if (data == null) {
    return (
      <DetailLoadError
        backTo="/invoices"
        title={t('invoices.title')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  const { invoice, lineItems, taxBreakdown, creditedInvoice, creditNote } = data;
  const discountTotals = invoiceDiscountTotals(lineItems);
  const isCreditNote = invoice.kind === 'credit_note';
  const fleetId = invoice.fleetId ?? null;
  const isFleetInvoice = fleetId != null;
  // A member invoice lists one driver's sessions: its lines are not grouped by driver.
  const isMemberInvoice = isFleetInvoice && invoice.memberBilled === true;
  const billTo = readBillTo(invoice.billTo);
  const driverGroups = isFleetInvoice && !isMemberInvoice ? groupLinesByDriver(lineItems) : null;
  const canMarkPaid = canRecordPayment && !isCreditNote && invoice.status === 'issued';
  const canCredit =
    canWriteCreditNotes &&
    !isCreditNote &&
    (invoice.status === 'issued' || invoice.status === 'paid');
  const canVoid = canWrite && invoice.status === 'draft';
  const payment = invoicePaymentState({
    status: invoice.status,
    kind: invoice.kind,
    totalCents: invoice.totalCents,
    amountPaidCents: invoice.amountPaidCents ?? 0,
    dueAt: invoice.dueAt,
  });
  // Record Payment assigns money here: it needs money still owed (POST needs payments:write).
  const canRecord = canMarkPaid && payment.outstandingCents > 0;
  // The ledger rows of an invoice span sites: a fleet user (scoped to its fleets) never reads them.
  const showPayments = canReadPayments && !isFleetUser && !isCreditNote;
  const showSessions = canReadSessions && !isFleetUser;
  const paidAtError = paymentDayError(
    paidAt,
    companyTimezone,
    t,
    invoice.issuedAt != null
      ? { at: invoice.issuedAt, message: t('invoices.paidBeforeIssue') }
      : undefined,
  );
  const creditReasonInvalid = creditReason.trim() === '';

  function openMarkPaid(): void {
    setPaidAt(dayOf(new Date(), companyTimezone));
    setPaymentReference('');
    setPaidSubmitted(false);
    setPaidOpen(true);
  }

  function openCredit(): void {
    setCreditReason('');
    setCreditSubmitted(false);
    setCreditOpen(true);
  }

  /** What did not work and why: two files that fail one after the other are told apart. */
  function sayFileFailed(title: string, err: unknown): void {
    toast({ variant: 'destructive', title, description: getErrorMessage(err, t) });
  }

  function handleDownload(): void {
    downloadApiFile(`/v1/invoices/${invoice.id}/pdf`, `${invoice.invoiceNumber}.pdf`).catch(
      (err: unknown) => {
        sayFileFailed(t('invoices.pdfDownloadFailed'), err);
      },
    );
  }

  function handlePrint(): void {
    void fetchInvoicePdf(invoice)
      .then(printPdf)
      .catch((err: unknown) => {
        sayFileFailed(t('invoices.printFailed'), err);
      });
  }

  function renderLine(item: InvoiceLineItem, index: number): React.JSX.Element {
    const row = (
      <TableRow
        key={item.id}
        data-testid="invoice-line"
        className={index % 2 === 1 ? 'bg-muted/30' : undefined}
      >
        <TableCell>{describeInvoiceLine(item, t, i18n.language)}</TableCell>
        <TableCell>
          {item.sessionId != null ? (
            isFleetUser ? (
              sessionLabel(
                t,
                { stationOcppId: item.sessionStationOcppId, startedAt: item.sessionStartedAt },
                timezone,
              )
            ) : (
              <EntityLink to={`/sessions/${item.sessionId}`} className="text-link hover:underline">
                {sessionLabel(
                  t,
                  { stationOcppId: item.sessionStationOcppId, startedAt: item.sessionStartedAt },
                  timezone,
                )}
              </EntityLink>
            )
          ) : (
            '-'
          )}
        </TableCell>
        <TableCell className="text-right">{Number(item.quantity).toString()}</TableCell>
        <TableCell className="text-right">
          {/* Before the discount, like the amount beside it and the PDF. */}
          {formatCents(
            isDiscountedLine(item) ? lineListNet(item) : item.unitPriceCents,
            invoice.currency,
          )}
        </TableCell>
        <TableCell className="text-right">
          {t('invoices.taxRateValue', { rate: formatTaxPercent(item.taxRate) })}
        </TableCell>
        <TableCell className="text-right">
          {formatCents(lineListNet(item), invoice.currency)}
        </TableCell>
      </TableRow>
    );
    if (!isDiscountedLine(item)) return row;
    return (
      <Fragment key={item.id}>
        {row}
        <TableRow
          data-testid="invoice-line-discount"
          className={index % 2 === 1 ? 'bg-muted/30' : undefined}
        >
          <TableCell colSpan={5} className="pl-8 text-muted-foreground">
            {t('invoices.discountRow', { label: item.discountLabel ?? '' })}
          </TableCell>
          <TableCell className="text-right text-muted-foreground">
            {formatCents(-(item.discountCents ?? 0), invoice.currency)}
          </TableCell>
        </TableRow>
      </Fragment>
    );
  }

  return (
    <div className="space-y-6">
      <DetailPage
        backTo={
          fleetId != null
            ? `/fleets/${fleetId}?tab=billing&sub=invoices`
            : invoice.driverId != null
              ? `/drivers/${invoice.driverId}?tab=invoices`
              : '/invoices'
        }
        title={invoice.invoiceNumber}
        subtitle={
          isCreditNote && (
            <p className="text-sm text-muted-foreground">{t('invoices.kinds.credit_note')}</p>
          )
        }
        badges={
          <>
            <Badge variant={operatorTone('invoice', invoice.status)}>
              {t(`invoices.status.${invoice.status}`)}
            </Badge>
            {payment.state != null && <PaymentStateBadge state={payment.state} />}
          </>
        }
        nav={
          !isFleetUser && (
            <EntityNavButtons resource="invoices" basePath="/invoices" currentId={id} />
          )
        }
        actions={
          <div className="contents" data-testid="invoice-actions">
            <PrintButton size="header" label={t('invoices.print')} onClick={handlePrint} />
            <DownloadButton
              size="header"
              label={t(data.einvoice != null ? 'invoices.downloadPlainPdf' : 'invoices.download')}
              onClick={handleDownload}
            />
            {canWrite && (invoice.driverId != null || isFleetInvoice) && (
              <EmailButton
                size="header"
                label={t(invoice.sentAt != null ? 'invoices.resend' : 'invoices.send')}
                access="invoices:write"
                onClick={() => {
                  setResendOpen(true);
                }}
              />
            )}
            {canRecord && (
              <RecordPaymentButton
                size="header"
                label={t('invoices.recordPayment')}
                access="payments:write"
                onClick={() => {
                  setRecordOpen(true);
                }}
              />
            )}
            {canMarkPaid && (
              <MarkPaidButton
                size="header"
                label={t('invoices.markPaid')}
                access={['invoices:read', 'payments:write']}
                onClick={openMarkPaid}
              />
            )}
            {canCredit && (
              <CreditNoteButton
                size="header"
                label={t('invoices.issueCreditNote')}
                access={['invoices:read', 'creditNotes:write']}
                onClick={openCredit}
              />
            )}
            {canVoid && (
              <VoidButton
                size="header"
                label={t('invoices.voidInvoice')}
                access="invoices:write"
                onClick={() => {
                  setVoidOpen(true);
                }}
              />
            )}
          </div>
        }
      />

      <ConfirmDialog
        open={voidOpen}
        onOpenChange={setVoidOpen}
        title={t('invoices.voidInvoice')}
        description={t('invoices.confirmVoid')}
        confirmLabel={t('invoices.void')}
        isPending={voidMutation.isPending}
        onConfirm={() => {
          voidMutation.mutate();
          return false;
        }}
      />

      <ConfirmDialog
        open={paidOpen}
        onOpenChange={setPaidOpen}
        variant="default"
        title={t('invoices.markPaid')}
        description={t('invoices.markPaidDescription')}
        confirmLabel={t('invoices.markPaid')}
        isPending={markPaidMutation.isPending}
        onConfirm={() => {
          setPaidSubmitted(true);
          if (paidAtError != null) return false;
          const reference = paymentReference.trim();
          markPaidMutation.mutate({
            paidAt: paymentDayToIso(paidAt, companyTimezone, invoice.issuedAt ?? undefined),
            ...(reference !== '' ? { reference } : {}),
          });
          return false;
        }}
      >
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
          }}
        >
          <FormField
            id="invoice-paid-at"
            label={t('invoices.paymentDate')}
            error={paidSubmitted ? paidAtError : undefined}
          >
            <DateInput
              id="invoice-paid-at"
              value={paidAt}
              onChange={(value) => {
                setPaidAt(value);
              }}
            />
          </FormField>
          <FormField id="invoice-payment-reference" label={t('invoices.paymentReference')}>
            <Input
              id="invoice-payment-reference"
              value={paymentReference}
              maxLength={PAYMENT_REFERENCE_MAX}
              onChange={(e) => {
                setPaymentReference(e.target.value);
              }}
            />
          </FormField>
        </form>
      </ConfirmDialog>

      <ConfirmDialog
        open={creditOpen}
        onOpenChange={setCreditOpen}
        title={t('invoices.issueCreditNote')}
        description={t('invoices.confirmCreditNote')}
        confirmLabel={t('invoices.issueCreditNote')}
        isPending={creditMutation.isPending}
        onConfirm={() => {
          setCreditSubmitted(true);
          if (creditReasonInvalid) return false;
          creditMutation.mutate(creditReason.trim());
          return false;
        }}
      >
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
          }}
        >
          <FormField
            id="invoice-credit-reason"
            label={t('invoices.creditReason')}
            error={creditSubmitted && creditReasonInvalid && t('invoices.creditReasonRequired')}
          >
            <Textarea
              id="invoice-credit-reason"
              value={creditReason}
              maxLength={CREDIT_REASON_MAX}
              onChange={(e) => {
                setCreditReason(e.target.value);
              }}
            />
          </FormField>
        </form>
      </ConfirmDialog>

      <ConfirmDialog
        open={resendOpen}
        onOpenChange={setResendOpen}
        variant="default"
        title={t(isCreditNote ? 'invoices.resendCreditNote' : 'invoices.resendInvoice')}
        description={invoiceSendQuestion(
          {
            number: invoice.invoiceNumber,
            fleetName: isFleetInvoice && !isMemberInvoice ? (data.fleet?.name ?? '') : null,
            fleetEmails: data.fleetBillingContacts,
            driver: data.driver,
            withPdf: isFleetInvoice,
          },
          t,
        )}
        confirmLabel={t(invoice.sentAt != null ? 'invoices.resend' : 'invoices.send')}
        isPending={resendMutation.isPending}
        onConfirm={() => {
          resendMutation.mutate();
          return false;
        }}
      />

      {recordOpen && (
        <RecordPaymentDialog
          invoice={{
            id: invoice.id,
            currency: invoice.currency,
            outstandingCents: payment.outstandingCents,
            driverId: invoice.driverId,
            fleetId,
            ...(invoice.memberBilled != null ? { memberBilled: invoice.memberBilled } : {}),
          }}
          onOpenChange={setRecordOpen}
        />
      )}

      <InvoiceComplianceNotice problems={data.complianceProblems ?? []} scope="invoice" />

      <EInvoiceCard
        invoice={invoice}
        einvoice={data.einvoice}
        notApplicable={data.einvoiceNotApplicable}
        creditedInvoiceNumber={creditedInvoice?.invoiceNumber}
      />

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>
              {isCreditNote ? `${t('invoices.kinds.credit_note')} ` : ''}
              {invoice.invoiceNumber}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <DescriptionList layout="grid">
              <DescriptionItem label={t('invoices.billedTo')}>
                {billTo != null ? (
                  <div data-testid="invoice-bill-to">
                    <div>{billTo.name}</div>
                    {billTo.lines.map((line) => (
                      <div key={line} className="font-normal text-muted-foreground">
                        {line}
                      </div>
                    ))}
                    {billTo.taxId != null && (
                      <div className="font-normal text-muted-foreground">
                        {t('invoices.taxId', { id: billTo.taxId })}
                      </div>
                    )}
                  </div>
                ) : invoice.driverId != null ? (
                  <EntityLink
                    to={`/drivers/${invoice.driverId}`}
                    className="text-link hover:underline"
                  >
                    {data.driver != null
                      ? `${data.driver.firstName} ${data.driver.lastName}`.trim()
                      : invoice.driverId}
                  </EntityLink>
                ) : (
                  '-'
                )}
              </DescriptionItem>
              {isMemberInvoice && invoice.driverId != null && (
                <DescriptionItem label={t('invoices.driver')}>
                  <EntityLink
                    to={`/drivers/${invoice.driverId}`}
                    className="text-link hover:underline"
                  >
                    {data.driver != null
                      ? `${data.driver.firstName} ${data.driver.lastName}`.trim()
                      : invoice.driverId}
                  </EntityLink>
                </DescriptionItem>
              )}
              {isFleetInvoice && (
                <DescriptionItem
                  label={isMemberInvoice ? t('invoices.viaFleet') : t('invoices.fleet')}
                  valueTestId="invoice-fleet"
                >
                  <EntityLink
                    to={`/fleets/${fleetId}?tab=billing&sub=invoices`}
                    className="text-link hover:underline"
                  >
                    {data.fleet?.name ?? fleetId}
                  </EntityLink>
                </DescriptionItem>
              )}
              {invoice.periodStart != null && (
                <DescriptionItem label={t('invoices.period')}>
                  {formatPeriodMonth(invoice.periodStart, i18n.language)}
                </DescriptionItem>
              )}
              {invoice.status !== 'draft' && (
                <DescriptionItem label={t('invoices.sentAt')}>
                  {invoice.sentAt != null
                    ? formatDateTime(invoice.sentAt, timezone)
                    : t('invoices.notSent')}
                </DescriptionItem>
              )}
              {isFleetInvoice && invoice.overdueNoticeSentAt != null && (
                <DescriptionItem label={t('invoices.overdueNoticeSentAt')}>
                  {formatDateTime(invoice.overdueNoticeSentAt, timezone)}
                </DescriptionItem>
              )}
              <DescriptionItem label={t('invoices.issuedAt')}>
                {invoice.issuedAt != null ? formatDateTime(invoice.issuedAt, companyTimezone) : '-'}
              </DescriptionItem>
              {!isCreditNote && (
                <DescriptionItem label={t('invoices.dueAt')}>
                  {invoice.dueAt != null ? formatDateTime(invoice.dueAt, companyTimezone) : '-'}
                </DescriptionItem>
              )}
              {creditedInvoice != null && (
                <DescriptionItem label={t('invoices.creditsInvoice')}>
                  <EntityLink
                    to={`/invoices/${creditedInvoice.id}`}
                    className="text-link hover:underline"
                  >
                    {creditedInvoice.invoiceNumber}
                  </EntityLink>
                </DescriptionItem>
              )}
              {creditNote != null && (
                <DescriptionItem label={t('invoices.creditedBy')}>
                  <EntityLink
                    to={`/invoices/${creditNote.id}`}
                    className="text-link hover:underline"
                  >
                    {creditNote.invoiceNumber}
                  </EntityLink>
                </DescriptionItem>
              )}
              {invoice.creditReason != null && (
                <DescriptionItem label={t('invoices.creditReason')} valueClassName="break-words">
                  {invoice.creditReason}
                </DescriptionItem>
              )}
              <DescriptionItem label={t('payments.currency')}>{invoice.currency}</DescriptionItem>
              {payment.state != null && (
                <DescriptionItem
                  label={t('invoices.columns.outstanding')}
                  valueTestId="invoice-outstanding"
                >
                  {formatCents(payment.outstandingCents, invoice.currency)}
                </DescriptionItem>
              )}
              {invoice.paidAt != null && (
                <DescriptionItem label={t('invoices.paidAt')}>
                  {formatDateTime(invoice.paidAt, companyTimezone)}
                </DescriptionItem>
              )}
              {invoice.paymentReference != null && (
                <DescriptionItem
                  label={t('invoices.paymentReference')}
                  valueClassName="break-words"
                >
                  {invoice.paymentReference}
                </DescriptionItem>
              )}
            </DescriptionList>
          </CardContent>
        </Card>

        {showPayments && <InvoicePaymentsCard invoiceId={invoice.id} timezone={companyTimezone} />}
        {showPayments && <InvoiceRefundsCard invoiceId={invoice.id} timezone={companyTimezone} />}

        <Card>
          <CardHeader>
            <CardTitle>{t('invoices.lineItems')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('invoices.description')}</TableHead>
                    <TableHead>{t('invoices.session')}</TableHead>
                    <TableHead className="text-right">{t('invoices.quantity')}</TableHead>
                    <TableHead className="text-right">{t('invoices.unitPrice')}</TableHead>
                    <TableHead className="text-right">{t('invoices.taxRate')}</TableHead>
                    <TableHead className="text-right">{t('invoices.amount')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {driverGroups != null
                    ? driverGroups.map((group) => {
                        const name = group.fleetCards
                          ? t('invoices.fleetCards')
                          : group.driverName !== ''
                            ? group.driverName
                            : t('invoices.unknownDriver');
                        return (
                          <Fragment
                            key={group.driverId ?? (group.fleetCards ? 'fleet-cards' : 'unknown')}
                          >
                            <TableRow data-testid="invoice-driver-group">
                              <TableCell colSpan={6} className="font-semibold">
                                {group.driverId != null && !isFleetUser ? (
                                  <EntityLink
                                    to={`/drivers/${group.driverId}`}
                                    className="text-link hover:underline"
                                  >
                                    {name}
                                  </EntityLink>
                                ) : (
                                  name
                                )}
                              </TableCell>
                            </TableRow>
                            {group.items.map((item, i) => renderLine(item, i))}
                            <TableRow>
                              <TableCell colSpan={5} className="text-right text-muted-foreground">
                                {t('invoices.driverSubtotal', { driver: name })}
                              </TableCell>
                              <TableCell className="text-right">
                                {formatCents(group.netCents, invoice.currency)}
                              </TableCell>
                            </TableRow>
                          </Fragment>
                        );
                      })
                    : lineItems.map((item, i) => renderLine(item, i))}
                  {discountTotals != null && (
                    <>
                      <TableRow className="hidden sm:table-row">
                        <TableCell colSpan={5} className="text-right text-muted-foreground">
                          {t('invoices.listSubtotal')}
                        </TableCell>
                        <TableCell className="text-right">
                          {formatCents(discountTotals.listSubtotalCents, invoice.currency)}
                        </TableCell>
                      </TableRow>
                      <TableRow className="hidden sm:table-row">
                        <TableCell colSpan={5} className="text-right text-muted-foreground">
                          {t('invoices.discountsTotal')}
                        </TableCell>
                        <TableCell className="text-right">
                          {formatCents(-discountTotals.discountsTotalCents, invoice.currency)}
                        </TableCell>
                      </TableRow>
                    </>
                  )}
                  <TableRow className="hidden sm:table-row">
                    <TableCell colSpan={5} className="text-right text-muted-foreground">
                      {t('invoices.subtotalNet')}
                    </TableCell>
                    <TableCell className="text-right">
                      {formatCents(invoice.subtotalCents, invoice.currency)}
                    </TableCell>
                  </TableRow>
                  <TableRow className="hidden sm:table-row">
                    <TableCell colSpan={5} className="text-right text-muted-foreground">
                      {t('invoices.totalTax')}
                    </TableCell>
                    <TableCell className="text-right">
                      {formatCents(invoice.taxCents, invoice.currency)}
                    </TableCell>
                  </TableRow>
                  <TableRow className="hidden sm:table-row">
                    <TableCell colSpan={5} className="text-right font-bold">
                      {t('invoices.total')}
                    </TableCell>
                    <TableCell className="text-right font-bold">
                      {formatCents(invoice.totalCents, invoice.currency)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
            {/* Below sm the table scrolls sideways, so the totals sit under it in full view. */}
            <DescriptionList
              layout="rows"
              className="mt-4 gap-x-4 gap-y-1 sm:hidden"
              data-testid="invoice-totals-mobile"
            >
              {discountTotals != null && (
                <>
                  <DescriptionItem label={t('invoices.listSubtotal')} align="end">
                    {formatCents(discountTotals.listSubtotalCents, invoice.currency)}
                  </DescriptionItem>
                  <DescriptionItem label={t('invoices.discountsTotal')} align="end">
                    {formatCents(-discountTotals.discountsTotalCents, invoice.currency)}
                  </DescriptionItem>
                </>
              )}
              <DescriptionItem label={t('invoices.subtotalNet')} align="end">
                {formatCents(invoice.subtotalCents, invoice.currency)}
              </DescriptionItem>
              <DescriptionItem label={t('invoices.totalTax')} align="end">
                {formatCents(invoice.taxCents, invoice.currency)}
              </DescriptionItem>
              <DescriptionItem
                label={t('invoices.total')}
                align="end"
                labelClassName="font-bold text-foreground"
                valueClassName="font-bold"
              >
                {formatCents(invoice.totalCents, invoice.currency)}
              </DescriptionItem>
            </DescriptionList>
            <p className="mt-2 text-xs text-muted-foreground">{t('invoices.amountsExcludeTax')}</p>
            {isCreditNote && creditedInvoice?.paidAt != null && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t('invoices.creditNotePaidNote')}
              </p>
            )}
          </CardContent>
        </Card>

        {showSessions && (
          <BilledSessionsCard
            invoiceId={invoice.id}
            lines={lineItems}
            currency={invoice.currency}
            timezone={timezone}
          />
        )}

        <Card>
          <CardHeader>
            <CardTitle>{t('invoices.taxSummary')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('invoices.taxRate')}</TableHead>
                    <TableHead className="text-right">{t('invoices.netAmount')}</TableHead>
                    <TableHead className="text-right">{t('invoices.tax')}</TableHead>
                    <TableHead className="text-right">{t('invoices.grossAmount')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {taxBreakdown.map((line) => (
                    <TableRow key={line.taxRate}>
                      <TableCell>
                        {t('invoices.taxRateValue', { rate: formatTaxPercent(line.taxRate) })}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCents(line.netCents, invoice.currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCents(line.taxCents, invoice.currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCents(line.grossCents, invoice.currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>

      {canReadAudit && (
        <CollapsibleCard
          title={t('audit.history')}
          description={t('invoices.historyDescription')}
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          contentClassName="border-t p-0"
        >
          <EntityHistoryTab
            entityType="invoice"
            entityId={id ?? ''}
            title=""
            className="rounded-none border-0 shadow-none"
          />
        </CollapsibleCard>
      )}
    </div>
  );
}
