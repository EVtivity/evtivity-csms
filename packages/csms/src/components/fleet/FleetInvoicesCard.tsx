// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Trans, useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle, Download, FileMinus, Mail } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { GuidedEmptyState } from '@/components/ui/guided-empty-state';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { StatTile } from '@/components/ui/stat-tile';
import { StatGrid } from '@/components/dashboard/StatCard';
import { MonthPicker } from '@/components/ui/month-picker';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import type { DriverInvoice } from '@/components/driver/DriverInvoicesTab';
import { api } from '@/lib/api';
import { downloadApiFile } from '@/lib/csv-download';
import { useHasPermission, useIsFleetUser } from '@/lib/auth';
import { getErrorMessage, isStateConflict } from '@/lib/error-message';
import { SaveError } from '@/components/ui/field-error';
import {
  invoiceIssuedToast,
  invoiceSendQuestion,
  invoiceSentToast,
  type InvoiceIssueResult,
  type InvoiceSendResult,
  type InvoiceSendTarget,
} from '@/lib/invoice-send';
import { formatCents, formatNumber } from '@/lib/formatting';
import { currentMonth, formatPeriodMonth, previousMonth } from '@/lib/fleet-invoice';
import { sessionLabel } from '@/lib/session-label';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { EntityLink } from '@/components/entity-link';
import { BillToButton } from '@/components/bill-to-button';
import { GenerateButton } from '@/components/generate-button';
import { useBillingRecipientMove } from './use-billing-recipient-move';
import type { InvoicePaymentState } from '@evtivity/lib/invoice-payment-state';
import { PaymentStateBadge } from '@/components/invoices/PaymentStateBadge';
import { changedInvoiceTotal, type InvoiceTotalQuestion } from '@/lib/invoice-total';
import { InvoiceTotalChanged } from '@/components/invoices/InvoiceTotalChanged';
import { RecipientAddressWarning } from '@/components/invoices/RecipientAddressWarning';
import { FleetMemberInvoices } from './FleetMemberInvoices';
import type { FleetMemberPreview } from './FleetMemberInvoices';
import type { AccountInvoiceRecipient } from './FleetBillingTab';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { useClientPage } from '@/hooks/use-client-page';
import { useClientSort, type ClientSortAccessors } from '@/hooks/use-client-sort';
import { useListPage } from '@/hooks/use-list-page';
import { fleetInvoicesKey } from '@/lib/list-query-keys';

/** The sort keys of `GET /v1/fleets/:id/invoices` (`fleetInvoiceListSort` in the API). */
const FLEET_INVOICE_SORT_KEYS = [
  'invoiceNumber',
  'periodStart',
  'billedTo',
  'status',
  'issuedAt',
  'dueAt',
  'sentAt',
  'total',
] as const;
type FleetInvoiceSortKey = (typeof FLEET_INVOICE_SORT_KEYS)[number];

/** Why the fleet invoice leaves an unbilled account session off. */
export type FleetInvoiceExclusion = 'other_currency' | 'zero_cost' | 'uncosted';

/** GET /v1/fleets/:id/billing/unbilled */
export interface FleetUnbilledPreview {
  fleetId: string;
  period: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  sessionCount: number;
  energyWh: number;
  netCents: number;
  taxCents: number;
  totalCents: number;
  /** The part of the totals from months before the period. */
  earlier?: { sessionCount: number; totalCents: number };
  beforeDiscount?: boolean;
  /** What the invoice is issued over: after the fleet discount. */
  issueTotalCents?: number;
  recipientAddressMissing?: boolean;
  reverseCharge?: boolean;
  drivers: Array<{
    driverId: string | null;
    driverName: string;
    /** The sessions of the fleet's RFID cards no member held. */
    fleetCards?: boolean;
    sessionCount: number;
    energyWh: number;
    netCents: number;
    taxCents: number;
    totalCents: number;
  }>;
  /** Left out for a fleet user, who sees only the sessions billed to the fleet. */
  excluded?: Array<{
    sessionId: string;
    stationName?: string;
    driverId: string | null;
    driverName: string;
    endedAt: string | null;
    reason: FleetInvoiceExclusion;
    currency: string;
    finalCostCents: number | null;
  }>;
  excludedCount?: number;
  existingInvoice: { id: string; invoiceNumber: string; status: string } | null;
  /** Member invoices of the period (fleets that invoice each driver); the totals above leave them out. */
  members?: FleetMemberPreview[];
}

/** A row of GET /v1/fleets/:id/invoices. */
export interface FleetInvoiceRow extends DriverInvoice {
  fleetId: string | null;
  fleetName: string | null;
  /** A member invoice: addressed to the driver driverId (driverName). */
  memberBilled?: boolean;
  driverName?: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  sentAt: string | null;
  outstandingCents?: number;
  paymentState?: InvoicePaymentState | null;
}

type FleetUnbilledDriverRow = FleetUnbilledPreview['drivers'][number];

/** The sort keys of the unbilled drivers table, sorted in the browser (distinct from the member table's). */
export const FLEET_UNBILLED_DRIVER_SORT_KEYS = [
  'driverName',
  'driverSessions',
  'driverEnergy',
  'driverTotal',
] as const;
type FleetUnbilledDriverSortKey = (typeof FLEET_UNBILLED_DRIVER_SORT_KEYS)[number];

const DRIVER_SORT_VALUES: ClientSortAccessors<FleetUnbilledDriverRow, FleetUnbilledDriverSortKey> =
  {
    driverName: (row) => row.driverName,
    driverSessions: (row) => row.sessionCount,
    driverEnergy: (row) => row.energyWh,
    driverTotal: (row) => row.totalCents,
  };

const EMPTY_DRIVERS: FleetUnbilledDriverRow[] = [];

/** After "Invoice All Members" the preview is read again every 5 s for 2 minutes. */
const BATCH_POLL_MS = 5_000;
const BATCH_POLL_WINDOW_MS = 120_000;

/** The drivers of the fleet's own preview rows (a row without a driver cannot move). */
function fleetDriverIds(data: FleetUnbilledPreview): string[] {
  return data.drivers.flatMap((d) => (d.driverId != null ? [d.driverId] : []));
}

function kwh(energyWh: number): string {
  return `${formatNumber(energyWh / 1000, 2)} kWh`;
}

/**
 * The Unbilled Sessions card of the fleet Billing tab: the unbilled preview of a month with
 * Generate and, for a fleet that invoices each driver, the member invoices. Hidden without
 * invoices:read.
 */
export function FleetUnbilledSessionsCard({
  fleetId,
  recipient = 'fleet',
}: {
  fleetId: string;
  recipient?: AccountInvoiceRecipient | undefined;
}): React.JSX.Element | null {
  const canRead = useHasPermission('invoices:read');
  if (!canRead) return null;
  return <FleetUnbilledCard fleetId={fleetId} recipient={recipient} />;
}

/** The fleet's invoices and credit notes (the Invoices sub-tab). Hidden without invoices:read. */
export function FleetInvoiceListCard({ fleetId }: { fleetId: string }): React.JSX.Element | null {
  const canRead = useHasPermission('invoices:read');
  if (!canRead) return null;
  return <FleetInvoiceList fleetId={fleetId} />;
}

function FleetUnbilledCard({
  fleetId,
  recipient,
}: {
  fleetId: string;
  recipient: AccountInvoiceRecipient;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const timezone = useUserTimezone();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('invoices:write');
  // A fleet user has no driver or session pages to open.
  const isFleetUser = useIsFleetUser();
  const [period, setPeriod] = useState(() => (isFleetUser ? currentMonth() : previousMonth()));
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** The total the question names: the API issues no invoice over another one. */
  const [question, setQuestion] = useState<InvoiceTotalQuestion | null>(null);
  // Until when the preview follows an "Invoice All Members" run in the background.
  const [pollUntil, setPollUntil] = useState(0);
  const move = useBillingRecipientMove(fleetId, period);

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['fleets', fleetId, 'unbilled', period],
    queryFn: () =>
      api.get<FleetUnbilledPreview>(`/v1/fleets/${fleetId}/billing/unbilled?period=${period}`),
    enabled: /^\d{4}-\d{2}$/.test(period),
    refetchInterval: () => (Date.now() < pollUntil ? BATCH_POLL_MS : false),
  });
  // The month's totals cover every row, so the rows page in the browser.
  const driverSort = useListSort(FLEET_UNBILLED_DRIVER_SORT_KEYS);
  const sortedDrivers = useClientSort(
    data?.drivers ?? EMPTY_DRIVERS,
    driverSort,
    DRIVER_SORT_VALUES,
  );
  const driverRows = useClientPage(sortedDrivers.rows, `${period}|${sortedDrivers.pageKey}`);
  const excludedRows = useClientPage(data?.excluded ?? [], period);

  const generate = useMutation({
    mutationFn: () =>
      api.post<InvoiceIssueResult & { invoice: { id: string } }>(`/v1/fleets/${fleetId}/invoices`, {
        period,
        expectedTotalCents: question?.totalCents,
      }),
    onSuccess: (result) => {
      toast(
        invoiceIssuedToast(
          result,
          {
            emailed: t('fleets.invoices.generated'),
            noRecipient: t('fleets.invoices.generatedNotEmailed'),
          },
          t,
        ),
      );
      setConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId] });
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
    },
    onError: (err: unknown) => {
      const changed = changedInvoiceTotal(err);
      if (changed != null) {
        setQuestion({ ...changed, changed: true });
        void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'unbilled'] });
        return;
      }
      // Another person issued it: the question is settled, and the month shows their invoice.
      if (!isStateConflict(err)) return;
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
      setConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId] });
    },
  });

  const monthRunning = period === currentMonth();
  const monthLabel = formatPeriodMonth(period, i18n.language);
  const money = (cents: number): string => formatCents(cents, data?.currency ?? 'USD');
  const canGenerate =
    canWrite &&
    !monthRunning &&
    data != null &&
    data.sessionCount > 0 &&
    data.existingInvoice == null;
  // A fleet that invoices each driver has nothing of its own: the member invoices stand alone.
  const membersOnly =
    recipient === 'member' &&
    data != null &&
    data.sessionCount === 0 &&
    data.existingInvoice == null &&
    (data.members ?? []).length > 0;

  return (
    <TabPanel
      data-testid="fleet-billing-unbilled"
      title={t('fleets.invoices.unbilledTitle')}
      description={t('fleets.invoices.unbilledDescription')}
      bodyClassName="space-y-4 text-sm"
      actions={
        <div className="flex w-full items-end gap-2 sm:w-auto">
          <FormField
            id="fleet-invoice-period"
            label={t('fleets.invoices.period')}
            as="custom"
            compact
            className="min-w-0 flex-1 sm:flex-none"
          >
            <MonthPicker
              id="fleet-invoice-period"
              value={period}
              latest={currentMonth()}
              onChange={setPeriod}
              className="w-full sm:w-48"
            />
          </FormField>
          {canWrite && !membersOnly && (
            <GenerateButton
              access="invoices:write"
              label={t('fleets.invoices.generate')}
              disabled={!canGenerate || generate.isPending}
              onClick={() => {
                if (data == null) return;
                setQuestion({
                  totalCents: data.issueTotalCents ?? data.totalCents,
                  currency: data.currency,
                  changed: false,
                });
                generate.reset();
                setConfirmOpen(true);
              }}
              phoneCompact
              className="shrink-0"
            />
          )}
        </div>
      }
    >
      {isLoading ? (
        <LoadingState />
      ) : isError || data == null ? (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      ) : (
        <>
          {monthRunning && (
            <p className="text-muted-foreground" data-testid="fleet-invoice-running-month">
              {t('fleets.invoices.monthRunning', { month: monthLabel })}
            </p>
          )}
          {membersOnly ? null : data.existingInvoice != null ? (
            <p className="text-muted-foreground" data-testid="fleet-invoice-existing">
              <Trans
                i18nKey="fleets.invoices.monthInvoiced"
                values={{ month: monthLabel, number: data.existingInvoice.invoiceNumber }}
                components={{
                  invoice: (
                    <EntityLink
                      to={`/invoices/${data.existingInvoice.id}`}
                      className="text-link hover:underline"
                    >
                      {data.existingInvoice.invoiceNumber}
                    </EntityLink>
                  ),
                }}
              />
            </p>
          ) : monthRunning ? null : data.sessionCount > 0 ? (
            <p className="text-muted-foreground" data-testid="fleet-invoice-not-invoiced">
              {t('fleets.invoices.monthNotInvoiced', { month: monthLabel })}
            </p>
          ) : (
            <p className="text-muted-foreground" data-testid="fleet-invoice-nothing">
              {t('fleets.invoices.nothingToInvoice', { month: monthLabel })}
            </p>
          )}
          {!membersOnly && (
            <StatGrid>
              <StatTile label={t('fleets.invoices.sessions')} value={data.sessionCount} />
              <StatTile label={t('fleets.invoices.energy')} value={kwh(data.energyWh)} />
              <StatTile label={t('fleets.invoices.net')} value={money(data.netCents)} />
              <StatTile label={t('fleets.invoices.tax')} value={money(data.taxCents)} />
              <StatTile label={t('fleets.invoices.total')} value={money(data.totalCents)} />
            </StatGrid>
          )}
          {!membersOnly && data.earlier != null && data.earlier.sessionCount > 0 && (
            <p className="text-muted-foreground" data-testid="fleet-unbilled-earlier">
              {t('fleets.invoices.earlierMonths', {
                count: data.earlier.sessionCount,
                amount: money(data.earlier.totalCents),
              })}
            </p>
          )}
          {data.beforeDiscount === true && (
            <p
              className="text-sm text-muted-foreground"
              data-testid="fleet-unbilled-before-discount"
            >
              {t('fleets.invoices.beforeDiscount')}
            </p>
          )}
          {data.reverseCharge === true && (
            <p
              className="text-sm text-muted-foreground"
              data-testid="fleet-unbilled-reverse-charge"
            >
              {t('fleets.invoices.reverseChargePreview')}
            </p>
          )}
          {data.drivers.length === 0 ? (
            data.existingInvoice != null && (
              <EmptyState>{t('fleets.invoices.noUnbilled')}</EmptyState>
            )
          ) : (
            <div className="space-y-2">
              {move.canMove && fleetDriverIds(data).length > 0 && (
                <div className="flex justify-end">
                  <BillToButton
                    access={move.canMove}
                    recipient="member"
                    label={t('billingRecipient.billAllToDrivers')}
                    onClick={() => {
                      move.request({
                        recipient: 'member',
                        driverIds: fleetDriverIds(data),
                        driverName: null,
                      });
                    }}
                  />
                </div>
              )}
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <SortableTableHead sortKey="driverName" sort={driverSort}>
                        {t('fleets.invoices.driver')}
                      </SortableTableHead>
                      <SortableTableHead
                        sortKey="driverSessions"
                        sort={driverSort}
                        className="text-right"
                      >
                        {t('fleets.invoices.sessions')}
                      </SortableTableHead>
                      <SortableTableHead
                        sortKey="driverEnergy"
                        sort={driverSort}
                        className="text-right"
                      >
                        {t('fleets.invoices.energy')}
                      </SortableTableHead>
                      <SortableTableHead
                        sortKey="driverTotal"
                        sort={driverSort}
                        className="text-right"
                      >
                        {t('fleets.invoices.total')}
                      </SortableTableHead>
                      {move.canMove && (
                        <TableHead className="text-right">{t('common.actions')}</TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {driverRows.pageItems.map((driver) => (
                      <TableRow
                        key={
                          driver.driverId ??
                          (driver.fleetCards === true ? 'fleet-cards' : 'unknown')
                        }
                      >
                        <TableCell>
                          {driver.driverId != null && isFleetUser ? (
                            driver.driverName !== '' ? (
                              driver.driverName
                            ) : (
                              t('invoices.unknownDriver')
                            )
                          ) : driver.driverId != null ? (
                            <EntityLink
                              to={`/drivers/${driver.driverId}`}
                              className="text-link hover:underline"
                            >
                              {driver.driverName !== ''
                                ? driver.driverName
                                : t('invoices.unknownDriver')}
                            </EntityLink>
                          ) : driver.fleetCards === true ? (
                            t('invoices.fleetCards')
                          ) : (
                            t('invoices.unknownDriver')
                          )}
                        </TableCell>
                        <TableCell className="text-right">{driver.sessionCount}</TableCell>
                        <TableCell className="text-right">{kwh(driver.energyWh)}</TableCell>
                        <TableCell className="text-right">{money(driver.totalCents)}</TableCell>
                        {move.canMove && (
                          <TableCell className="text-right">
                            {driver.driverId != null && (
                              <BillToButton
                                access={move.canMove}
                                recipient="member"
                                onClick={() => {
                                  if (driver.driverId == null) return;
                                  move.request({
                                    recipient: 'member',
                                    driverIds: [driver.driverId],
                                    driverName: driver.driverName,
                                  });
                                }}
                              />
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <Pagination
                page={driverRows.page}
                totalPages={driverRows.totalPages}
                onPageChange={driverRows.setPage}
              />
            </div>
          )}
          {move.dialog}
          {(recipient === 'member' || (data.members ?? []).length > 0) && (
            <FleetMemberInvoices
              fleetId={fleetId}
              period={period}
              monthLabel={monthLabel}
              currency={data.currency}
              members={data.members ?? []}
              discounted={data.beforeDiscount === true}
              onBatchStarted={() => {
                setPollUntil(Date.now() + BATCH_POLL_WINDOW_MS);
              }}
            />
          )}
          {data.excluded != null && (data.excludedCount ?? 0) > 0 && (
            <div className="space-y-2" data-testid="fleet-invoice-excluded">
              <p className="font-medium">
                {t('fleets.invoices.excludedTitle', { count: data.excludedCount })}
              </p>
              <ul className="space-y-1 text-muted-foreground">
                {excludedRows.pageItems.map((session) => (
                  <li key={session.sessionId}>
                    {isFleetUser ? (
                      sessionLabel(
                        t,
                        { stationOcppId: session.stationName, startedAt: session.endedAt },
                        timezone,
                      )
                    ) : (
                      <EntityLink
                        to={`/sessions/${session.sessionId}`}
                        className="text-link hover:underline"
                      >
                        {sessionLabel(
                          t,
                          { stationOcppId: session.stationName, startedAt: session.endedAt },
                          timezone,
                        )}
                      </EntityLink>
                    )}
                    {' · '}
                    {session.driverName !== '' ? session.driverName : t('invoices.unknownDriver')}
                    {' · '}
                    {t(`fleets.invoices.excludedReasons.${session.reason}`)}
                    {session.finalCostCents != null && session.reason === 'other_currency'
                      ? ` (${formatCents(session.finalCostCents, session.currency)})`
                      : ''}
                  </li>
                ))}
              </ul>
              <Pagination
                page={excludedRows.page}
                totalPages={excludedRows.totalPages}
                onPageChange={excludedRows.setPage}
              />
              {(data.excludedCount ?? 0) > data.excluded.length && (
                <p className="text-xs text-muted-foreground">
                  {t('fleets.invoices.excludedShownOf', {
                    shown: data.excluded.length,
                    count: data.excludedCount,
                  })}
                </p>
              )}
            </div>
          )}
        </>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        variant="default"
        title={t('fleets.invoices.generateTitle')}
        description={t('fleets.invoices.generateConfirm', {
          period: monthLabel,
          total: question != null ? formatCents(question.totalCents, question.currency) : '',
        })}
        confirmLabel={t('fleets.invoices.generate')}
        isPending={generate.isPending}
        onConfirm={() => {
          generate.mutate();
          return false;
        }}
      >
        {question?.changed === true && <InvoiceTotalChanged question={question} />}
        {question?.changed !== true && <SaveError error={generate.error} />}
        {data?.beforeDiscount === true && (
          <p className="text-sm text-muted-foreground">{t('fleets.invoices.afterDiscount')}</p>
        )}
        {data?.recipientAddressMissing === true && <RecipientAddressWarning />}
      </ConfirmDialog>
    </TabPanel>
  );
}

function FleetInvoiceList({ fleetId }: { fleetId: string }): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  // An invoice is issued and due on a day of the company.
  const companyTimezone = useCompanyTimezone();
  // Resend needs invoices:write, Mark Paid payments:write and a credit note
  // creditNotes:write, as their routes.
  const canWrite = useHasPermission('invoices:write');
  const canRecordPayment = useHasPermission('payments:write');
  const canWriteCreditNotes = useHasPermission('creditNotes:write');
  // A fleet user reads only fleet invoices, so there is nothing to filter by recipient.
  const isFleetUser = useIsFleetUser();
  const { page, setPage, pageSize, pageCount } = useListPage();
  const [recipientFilter, setRecipientFilter] = useState<'' | AccountInvoiceRecipient>('');
  const [sendTarget, setSendTarget] = useState<FleetInvoiceRow | null>(null);

  const urlSort = useListSort(FLEET_INVOICE_SORT_KEYS, { status: textsAt(t, 'invoices.status') });
  // A new sort starts again at page 1.
  const listSort: ListSort<FleetInvoiceSortKey> = {
    ...urlSort,
    toggle: (key) => {
      setPage(1);
      urlSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(urlSort.params).toString();

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...fleetInvoicesKey(fleetId), page, pageSize, recipientFilter, urlSort.params],
    queryFn: () =>
      api.get<{ data: FleetInvoiceRow[]; total: number }>(
        `/v1/fleets/${fleetId}/invoices?page=${String(page)}&limit=${String(pageSize)}${
          recipientFilter === '' ? '' : `&recipient=${recipientFilter}`
        }${sortQuery === '' ? '' : `&${sortQuery}`}`,
      ),
  });

  const send = useMutation({
    mutationFn: (invoiceId: string) =>
      api.post<InvoiceSendResult>(`/v1/invoices/${invoiceId}/send`, {}),
    onSuccess: (sent) => {
      toast(invoiceSentToast(sent, t('fleets.invoices.sent'), t));
      setSendTarget(null);
      void queryClient.invalidateQueries({ queryKey: fleetInvoicesKey(fleetId) });
    },
    onError: (err: unknown) => {
      if (!isStateConflict(err)) return;
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
      setSendTarget(null);
      void queryClient.invalidateQueries({ queryKey: fleetInvoicesKey(fleetId) });
    },
  });

  // Who gets the invoice: its page names the email addresses, the row here only the person.
  const { data: sendDetail } = useQuery({
    queryKey: ['invoices', sendTarget?.id],
    queryFn: () =>
      api.get<Pick<InvoiceSendTarget, 'driver'> & { fleetBillingContacts?: string[] | null }>(
        `/v1/invoices/${sendTarget?.id ?? ''}`,
      ),
    enabled: sendTarget != null,
  });

  const rows = data?.data ?? [];
  const totalPages = pageCount(data?.total ?? 0);

  function handleDownload(row: FleetInvoiceRow): void {
    downloadApiFile(`/v1/invoices/${row.id}/pdf`, `${row.invoiceNumber}.pdf`).catch(
      (err: unknown) => {
        toast({ variant: 'destructive', title: getErrorMessage(err, t) });
      },
    );
  }

  return (
    <TabPanel
      data-testid="fleet-billing-invoices"
      title={t('fleets.invoices.listTitle')}
      actions={
        isFleetUser ? undefined : (
          <FormField
            id="fleet-invoice-recipient-filter"
            label={t('fleets.invoices.recipient')}
            compact
          >
            <Select
              id="fleet-invoice-recipient-filter"
              className="sm:w-48"
              value={recipientFilter}
              onChange={(event) => {
                setRecipientFilter(event.target.value as '' | AccountInvoiceRecipient);
                setPage(1);
              }}
            >
              <option value="">{t('fleets.invoices.recipientAll')}</option>
              <option value="fleet">{t('fleets.invoices.recipientFleet')}</option>
              <option value="member">{t('fleets.invoices.recipientMember')}</option>
            </Select>
          </FormField>
        )
      }
    >
      {isLoading ? (
        <LoadingState />
      ) : isError ? (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      ) : rows.length === 0 ? (
        recipientFilter === '' ? (
          <GuidedEmptyState
            title={t('fleets.invoices.empty.title')}
            description={t(
              isFleetUser ? 'fleets.invoices.empty.fleetUser' : 'fleets.invoices.empty.description',
            )}
          />
        ) : (
          <EmptyState>{t('invoices.noMatches')}</EmptyState>
        )
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableTableHead sortKey="invoiceNumber" sort={listSort}>
                    {t('invoices.invoiceNumber')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="periodStart" sort={listSort}>
                    {t('invoices.period')}
                  </SortableTableHead>
                  {!isFleetUser && (
                    <SortableTableHead sortKey="billedTo" sort={listSort}>
                      {t('fleets.invoices.billedTo')}
                    </SortableTableHead>
                  )}
                  <SortableTableHead sortKey="status" sort={listSort}>
                    {t('common.status')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="issuedAt" sort={listSort}>
                    {t('invoices.issuedAt')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="dueAt" sort={listSort}>
                    {t('invoices.dueAt')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="sentAt" sort={listSort}>
                    {t('invoices.sentAt')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="total" sort={listSort} className="text-right">
                    {t('invoices.total')}
                  </SortableTableHead>
                  <TableHead className="text-right">{t('invoices.columns.outstanding')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const isCreditNote = row.kind === 'credit_note';
                  return (
                    <TableRow key={row.id} data-testid={`fleet-invoice-row-${row.id}`}>
                      <TableCell className="font-medium">
                        <EntityLink
                          to={`/invoices/${row.id}`}
                          className="text-link hover:underline"
                        >
                          {row.invoiceNumber}
                        </EntityLink>
                        {isCreditNote && (
                          <Badge variant="outline" className="mt-1 flex w-fit">
                            {t('invoices.kinds.credit_note')}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>{formatPeriodMonth(row.periodStart, i18n.language)}</TableCell>
                      {!isFleetUser && (
                        <TableCell>
                          {row.memberBilled === true && row.driverId != null ? (
                            <EntityLink
                              to={`/drivers/${row.driverId}`}
                              className="text-link hover:underline"
                            >
                              {row.driverName ?? t('invoices.unknownDriver')}
                            </EntityLink>
                          ) : (
                            t('fleets.invoices.recipientFleet')
                          )}
                        </TableCell>
                      )}
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={operatorTone('invoice', row.status)}>
                            {t(`invoices.status.${row.status}`)}
                          </Badge>
                          {row.status === 'issued' && row.paymentState != null && (
                            <PaymentStateBadge state={row.paymentState} />
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        {row.issuedAt != null ? formatDate(row.issuedAt, companyTimezone) : '-'}
                      </TableCell>
                      <TableCell>
                        {!isCreditNote && row.dueAt != null
                          ? formatDate(row.dueAt, companyTimezone)
                          : '-'}
                      </TableCell>
                      <TableCell>
                        {row.sentAt != null
                          ? formatDate(row.sentAt, timezone)
                          : t('invoices.notSent')}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatCents(row.totalCents, row.currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        {isCreditNote ? '-' : formatCents(row.outstandingCents ?? 0, row.currency)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t('invoices.download')}
                            title={t('invoices.download')}
                            onClick={() => {
                              handleDownload(row);
                            }}
                          >
                            <Download className="h-4 w-4" />
                          </Button>
                          {canWrite && (
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t('fleets.invoices.send')}
                              title={t('fleets.invoices.send')}
                              onClick={() => {
                                send.reset();
                                setSendTarget(row);
                              }}
                            >
                              <Mail className="h-4 w-4" />
                            </Button>
                          )}
                          {canRecordPayment && !isCreditNote && row.status === 'issued' && (
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t('invoices.markPaid')}
                              title={t('invoices.markPaid')}
                              onClick={() => {
                                void navigate(`/invoices/${row.id}?action=markPaid`);
                              }}
                            >
                              <CheckCircle className="h-4 w-4" />
                            </Button>
                          )}
                          {canWriteCreditNotes &&
                            !isCreditNote &&
                            (row.status === 'issued' || row.status === 'paid') && (
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={t('invoices.issueCreditNote')}
                                title={t('invoices.issueCreditNote')}
                                onClick={() => {
                                  void navigate(`/invoices/${row.id}?action=creditNote`);
                                }}
                              >
                                <FileMinus className="h-4 w-4" />
                              </Button>
                            )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {totalPages > 1 && (
            <div className="mt-4">
              <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
            </div>
          )}
        </>
      )}
      <ConfirmDialog
        open={sendTarget != null}
        onOpenChange={(open) => {
          if (!open) setSendTarget(null);
        }}
        variant="default"
        title={
          sendTarget?.memberBilled === true
            ? t('fleets.invoices.sendMemberTitle')
            : t('fleets.invoices.sendTitle')
        }
        description={invoiceSendQuestion(
          {
            number: sendTarget?.invoiceNumber ?? '',
            fleetName: sendTarget?.memberBilled === true ? null : (sendTarget?.fleetName ?? ''),
            fleetEmails: sendDetail?.fleetBillingContacts,
            driver: sendDetail?.driver ?? {
              firstName: sendTarget?.driverName ?? '',
              lastName: '',
              email: null,
            },
            withPdf: true,
          },
          t,
        )}
        confirmLabel={t('fleets.invoices.send')}
        isPending={send.isPending}
        onConfirm={() => {
          if (sendTarget != null) send.mutate(sendTarget.id);
          return false;
        }}
      >
        <SaveError error={send.error} />
      </ConfirmDialog>
    </TabPanel>
  );
}
