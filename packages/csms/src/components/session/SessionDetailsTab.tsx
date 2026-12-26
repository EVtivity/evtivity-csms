// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PlainName } from '@/components/ui/plain-name';
import { stopReasonName, triggerReasonName } from '@/lib/plain-names';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Leaf, AlertTriangle } from 'lucide-react';
import { CopyableId } from '@/components/copyable-id';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { Pagination } from '@/components/ui/pagination';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDateTime } from '@/lib/timezone';
import { eventTypeVariant } from '@/lib/status-variants';
import { formatNumber } from '@/lib/formatting';
import { sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import {
  SessionVehicle,
  type SessionVehicleCapture,
  type SessionVehicleInfo,
} from '@/components/session/SessionVehicle';
import { SessionCostCard, type SessionCost } from '@/components/session/SessionCostCard';
import { useChargingPointPath } from '@/hooks/use-charging-point-path';

interface TransactionEvent {
  id: number;
  eventType: string;
  seqNo: number;
  timestamp: string;
  triggerReason: string;
  offline: boolean;
}

interface SessionOverview {
  stationId: string;
  stationName: string | null;
  /** The unit (physical charger box) of the session's EVSE, null when it has none. */
  unitName?: string | null;
  /** OCPP EVSE and connector numbers and the connector type of the session, null when unknown. */
  evseId?: number | null;
  connectorId?: number | null;
  connectorType?: string | null;
  siteName: string | null;
  driverId: string | null;
  driverName: string | null;
  startedAt: string | null;
  endedAt: string | null;
  idleStartedAt: string | null;
  energyDeliveredWh: number | null;
  currentCostCents: number | null;
  finalCostCents: number | null;
  status: string;
  stoppedReason: string | null;
  reservationId: string | null;
  reservationNumber?: number | null;
  freeVend: boolean | null;
  /** The partner whose driver charges, with roaming:read. */
  roaming?: { partnerId: string; partnerName: string; tokenUid: string | null } | null;
  co2AvoidedKg: number | null;
  transactionId: string | null;
  token: {
    id: string;
    idToken: string;
    tokenType: string;
    pncContract?: { id: number; pcid: string; status: 'active' | 'revoked' } | null;
  } | null;
  vehicle: SessionVehicleInfo | null;
  deletedVehicleName?: string | null;
  vehicleCapture?: SessionVehicleCapture | null;
  autocharge?: boolean;
  cost?: SessionCost | null;
  metadata: Record<string, unknown> | null;
}

/** The stored event type (`started`) in words; the translations are keyed by the OCPP value. */
function eventTypeLabel(t: TFunction, eventType: string): string {
  const key = eventType.charAt(0).toUpperCase() + eventType.slice(1);
  return t(`transactions.types.${key}` as 'transactions.types.Started', {
    defaultValue: eventType,
  });
}

export interface SessionDetailsTabProps {
  session: SessionOverview;
  sessionId: string;
  currency: string;
  timezone: string;
  formatCents: (cents: number | null | undefined, currency: string) => string;
  formatDuration: (start: string | null, end: string | null) => string;
}

function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 text-sm">
      <span className="text-muted-foreground shrink-0 w-32">{label}</span>
      <div className="min-w-0 flex-1 wrap-anywhere">{children}</div>
    </div>
  );
}

export function SessionDetailsTab({
  session,
  sessionId,
  currency,
  timezone,
  formatCents,
  formatDuration,
}: SessionDetailsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const chargingPointPath = useChargingPointPath();

  const {
    data: txEventData,
    isLoading: txEventLoading,
    isError: txEventError,
    refetch: refetchTxEvents,
    page: txEventPage,
    totalPages: txEventTotalPages,
    setPage: setTxEventPage,
    total: txEventTotal,
  } = usePaginatedQuery<TransactionEvent>(
    ['sessions', sessionId, 'transaction-events'],
    `/v1/sessions/${sessionId}/transaction-events`,
  );

  // reservationTokenMismatch is written by the TransactionEvent.Started
  // projection when reservation.token_id doesn't match the session's matched
  // token. Don't abort the session (the EV is already charging), but operators
  // need to see it.
  const reservationMismatch =
    session.metadata != null && typeof session.metadata === 'object'
      ? (session.metadata['reservationTokenMismatch'] as
          | { expected?: string | null; actual?: string | null }
          | undefined)
      : undefined;

  return (
    <div className="space-y-6">
      {reservationMismatch != null && (
        <Alert variant="warning" className="items-start">
          <AlertTriangle className="mt-0.5 h-4 w-4" />
          <div>
            <AlertTitle>{t('sessions.reservationTokenMismatchTitle')}</AlertTitle>
            <AlertDescription>
              {t('sessions.reservationTokenMismatchDescription')}
              <div className="mt-2 text-xs">
                <div>
                  {t('sessions.expectedToken')}: {reservationMismatch.expected ?? t('common.na')}
                </div>
                <div>
                  {t('sessions.actualToken')}: {reservationMismatch.actual ?? t('common.na')}
                </div>
              </div>
            </AlertDescription>
          </div>
        </Alert>
      )}
      {/* Overview */}
      <TabPanel title={t('common.details')}>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Row label={t('sessions.station')}>
            <EntityLink
              to={`/stations/${session.stationId}`}
              className="text-link hover:underline"
              data-testid="session-charging-point"
            >
              {chargingPointPath(session) || t('common.na')}
            </EntityLink>
          </Row>
          <Row label={t('sessions.driver')}>
            {session.freeVend === true ? (
              <span className="text-muted-foreground">{t('sessions.freeVend')}</span>
            ) : session.driverName != null ? (
              <EntityLink
                to={`/drivers/${session.driverId ?? ''}`}
                className="text-link hover:underline block"
              >
                {session.driverName}
              </EntityLink>
            ) : (
              t('common.na')
            )}
          </Row>
          {session.roaming != null && (
            <Row label={t('sessions.roamingPartner')}>
              <EntityLink
                to={`/roaming/partners/${session.roaming.partnerId}`}
                className="text-link hover:underline"
              >
                {session.roaming.partnerName}
              </EntityLink>
              {session.roaming.tokenUid != null && (
                <span className="block text-sm text-muted-foreground">
                  {t('sessions.roamingToken', { token: session.roaming.tokenUid })}
                </span>
              )}
            </Row>
          )}
          <Row label={t('vehicles.vehicle')}>
            <SessionVehicle
              sessionId={sessionId}
              driverId={session.driverId}
              vehicle={session.vehicle}
              deletedVehicleName={session.deletedVehicleName}
              capture={session.vehicleCapture ?? null}
              autocharge={session.autocharge === true}
            />
          </Row>
          <Row label={t('sessions.started')}>
            {session.startedAt != null
              ? formatDateTime(session.startedAt, timezone)
              : t('common.na')}
          </Row>
          <Row label={t('sessions.ended')}>
            {session.endedAt != null ? formatDateTime(session.endedAt, timezone) : t('common.na')}
          </Row>
          {session.idleStartedAt != null && (
            <Row label={t('sessions.idleStartedAt')}>
              {formatDateTime(session.idleStartedAt, timezone)}
            </Row>
          )}
          <Row label={t('sessions.duration')}>
            {formatDuration(session.startedAt, session.endedAt)}
          </Row>
          <Row label={t('sessions.energy')}>
            {session.energyDeliveredWh != null
              ? t('sessions.energyKwh', {
                  value: formatNumber(session.energyDeliveredWh / 1000, 2),
                })
              : t('common.na')}
          </Row>
          {session.co2AvoidedKg != null && (
            <Row label={t('sessions.co2AvoidedLabel')}>
              <span className="inline-flex items-center gap-1 text-success">
                <Leaf className="h-4 w-4" />
                {t('sessions.co2AvoidedValue', {
                  value: formatNumber(parseFloat(String(session.co2AvoidedKg)), 2),
                })}
              </span>
            </Row>
          )}
          <Row label={t('payments.cost')}>
            {session.freeVend === true
              ? t('sessions.free')
              : formatCents(sessionDisplayCostCents(session), currency)}
          </Row>
          {session.token != null && (
            <Row label={t('sessions.token')}>
              <EntityLink to={`/tokens/${session.token.id}`} className="text-link hover:underline">
                {session.token.idToken}
              </EntityLink>{' '}
              <span className="ml-1 text-muted-foreground">{session.token.tokenType}</span>
            </Row>
          )}
          {session.token?.pncContract != null && (
            <Row label={t('sessions.pncContract')}>
              <span data-testid="session-pnc-contract">
                {t('sessions.pncContractPcid', { pcid: session.token.pncContract.pcid })}
              </span>{' '}
              <Badge
                variant={session.token.pncContract.status === 'active' ? 'success' : 'destructive'}
                className="ml-1"
              >
                {t(`drivers.pncContractStatus.${session.token.pncContract.status}`)}
              </Badge>
            </Row>
          )}
          <Row label={t('sessions.stoppedReason')}>
            {session.stoppedReason != null ? (
              <PlainName
                name={stopReasonName(t, session.stoppedReason)}
                code={session.stoppedReason}
              />
            ) : (
              '--'
            )}
          </Row>
          {session.reservationId != null && (
            <Row label={t('sessions.reservation')}>
              <EntityLink
                to={`/reservations/${session.reservationId}`}
                className="text-link hover:underline"
              >
                {session.reservationNumber != null
                  ? `#${String(session.reservationNumber)}`
                  : t('sessions.reservation')}
              </EntityLink>
            </Row>
          )}
        </div>
      </TabPanel>

      {session.cost != null && (
        <SessionCostCard
          cost={session.cost}
          currency={currency}
          active={session.status === 'active'}
        />
      )}

      {/* Transaction Events */}
      <TabPanel
        title={t('sessions.transactionEvents')}
        description={
          session.transactionId != null ? (
            <span className="flex items-center gap-1">
              <span>{t('sessions.transactionId')}:</span>
              <CopyableId id={session.transactionId} />
            </span>
          ) : undefined
        }
        actions={
          txEventTotal > 0 ? (
            <span className="text-sm text-muted-foreground">
              {t('sessions.eventCount', { count: txEventTotal })}
            </span>
          ) : undefined
        }
        isLoading={txEventLoading}
        isError={txEventError}
        onRetry={refetchTxEvents}
        isEmpty={txEventData == null || txEventData.length === 0}
        emptyMessage={t('sessions.noTransactionEvents')}
      >
        <>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('transactions.eventType')}</TableHead>
                  <TableHead>{t('transactions.seq')}</TableHead>
                  <TableHead>{t('transactions.triggerReason')}</TableHead>
                  <TableHead>{t('transactions.timestamp')}</TableHead>
                  <TableHead>{t('transactions.offline')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(txEventData ?? []).map((event) => (
                  <TableRow key={event.id}>
                    <TableCell>
                      <Badge variant={eventTypeVariant(event.eventType)}>
                        {eventTypeLabel(t, event.eventType)}
                      </Badge>
                    </TableCell>
                    <TableCell>{event.seqNo}</TableCell>
                    <TableCell>
                      <PlainName
                        name={triggerReasonName(t, event.triggerReason)}
                        code={event.triggerReason}
                      />
                    </TableCell>
                    <TableCell>{formatDateTime(event.timestamp, timezone)}</TableCell>
                    <TableCell>{event.offline ? t('common.yes') : t('common.no')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination
            page={txEventPage}
            totalPages={txEventTotalPages}
            onPageChange={setTxEventPage}
          />
        </>
      </TabPanel>
    </div>
  );
}
