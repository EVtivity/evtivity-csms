// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { useChargingPointPath } from '@/hooks/use-charging-point-path';
import { api } from '@/lib/api';
import { formatCents, formatDuration, formatNumber } from '@/lib/formatting';
import { stopReasonName } from '@/lib/plain-names';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { grossUnitPrice } from '@evtivity/lib/price-display';
import { formatUnitPrice } from '@evtivity/lib/currency';
import { TabPanel } from '@/components/ui/tab-panel';
import { SessionCostCard, type SessionCost } from '@/components/session/SessionCostCard';
import { fleetSessionsKey } from '@/lib/list-query-keys';

/** `GET /v1/fleets/:id/sessions/:sessionId`: the reduced session view a fleet user reads. */
export interface FleetSessionView {
  id: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  energyDeliveredWh: number;
  siteName: string | null;
  /** IANA time zone of the site. */
  siteTimezone?: string | null;
  stationName: string | null;
  unitName?: string | null;
  evseId?: number | null;
  connectorId?: number | null;
  connectorType?: string | null;
  driverName: string | null;
  /** The driver was erased: shown as Erased Driver, with no personal data. */
  driverErased?: boolean;
  cardLabel: string | null;
  currentCostCents?: number | null;
  finalCostCents?: number | null;
  currency?: string;
  stoppedReason?: string | null;
  /** The parts and the tax of the cost (payments:read). */
  cost?: Omit<SessionCost, 'tariffs'>;
  /** The unit prices behind the cost, one entry for each tariff that applied. */
  prices?: SessionPrice[];
}

export interface SessionPrice {
  startedAt: string | null;
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  idleFeePricePerMinute: string | null;
  taxRate: number;
  taxBasis: 'net' | 'gross';
}

const PRICE_PARTS = [
  ['pricePerKwh', 'perKwh'],
  ['pricePerMinute', 'perMinute'],
  ['pricePerSession', 'perSession'],
  ['idleFeePricePerMinute', 'idlePerMinute'],
] as const;

/** The unit prices of the fleet for this session, tax included, as the cost parts are. */
function SessionPrices({
  prices,
  currency,
  timezone,
}: {
  prices: readonly SessionPrice[];
  currency: string;
  timezone: string;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  return (
    <TabPanel title={t('fleets.sessionDialog.pricesTitle')}>
      <div className="space-y-4" data-testid="fleet-session-prices">
        {prices.map((price, index) => (
          <DescriptionList key={index} layout="rows" className="max-w-md">
            {prices.length > 1 && price.startedAt != null && (
              <DescriptionItem label={t('fleets.sessionDialog.pricesFrom')} align="end">
                {formatDateTime(price.startedAt, timezone)}
              </DescriptionItem>
            )}
            {PRICE_PARTS.map(([field, key]) => {
              const amount = Number(price[field] ?? 0);
              if (!(amount > 0)) return null;
              return (
                <DescriptionItem
                  key={field}
                  label={t(`fleets.sessionDialog.prices.${key}`)}
                  align="end"
                >
                  {formatUnitPrice(
                    grossUnitPrice(amount, price.taxRate, price.taxBasis),
                    currency,
                    i18n.language,
                  )}
                </DescriptionItem>
              );
            })}
          </DescriptionList>
        ))}
      </div>
    </TabPanel>
  );
}

interface FleetSessionDialogProps {
  fleetId: string;
  sessionId: string;
  onClose: () => void;
}

/** One session of the fleet session list, read only, for readers without the session page. */
export function FleetSessionDialog({
  fleetId,
  sessionId,
  onClose,
}: FleetSessionDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const chargingPointPath = useChargingPointPath();

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...fleetSessionsKey(fleetId), 'view', sessionId],
    queryFn: () => api.get<FleetSessionView>(`/v1/fleets/${fleetId}/sessions/${sessionId}`),
  });

  const cost =
    data?.currency != null
      ? sessionDisplayCostCents({
          status: data.status,
          currentCostCents: data.currentCostCents ?? null,
          finalCostCents: data.finalCostCents ?? null,
        })
      : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('fleets.sessionDialog.title')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {isLoading ? (
            <LoadingState />
          ) : isError || data == null ? (
            <ErrorState
              onRetry={() => {
                void refetch();
              }}
            />
          ) : (
            <div className="space-y-4">
              <DescriptionList data-testid="fleet-session-view">
                <DescriptionItem label={t('sessions.sessionId')}>{data.id}</DescriptionItem>
                <DescriptionItem label={t('sessions.chargingPoint')}>
                  {chargingPointPath({
                    siteName: data.siteName,
                    stationName: data.stationName,
                    unitName: data.unitName ?? null,
                    evseId: data.evseId ?? null,
                    connectorId: data.connectorId ?? null,
                    connectorType: data.connectorType ?? null,
                  }) || '-'}
                </DescriptionItem>
                <DescriptionItem label={t('common.status')}>
                  <Badge variant={operatorTone('session', data.status)}>
                    {t(`status.${data.status}`, { defaultValue: data.status })}
                  </Badge>
                </DescriptionItem>
                {data.stoppedReason != null && (
                  <DescriptionItem label={t('sessions.stoppedReason')}>
                    {stopReasonName(t, data.stoppedReason)}
                  </DescriptionItem>
                )}
                <DescriptionItem label={t('sessions.driverName')}>
                  {data.driverErased === true ? t('drivers.erasedName') : (data.driverName ?? '-')}
                </DescriptionItem>
                {data.cardLabel != null && (
                  <DescriptionItem label={t('fleets.sessionDialog.card')}>
                    {data.cardLabel}
                  </DescriptionItem>
                )}
                <DescriptionItem label={t('sessions.started')}>
                  {data.startedAt != null
                    ? formatDateTime(data.startedAt, data.siteTimezone ?? timezone)
                    : '-'}
                </DescriptionItem>
                <DescriptionItem label={t('sessions.ended')}>
                  {data.endedAt != null
                    ? formatDateTime(data.endedAt, data.siteTimezone ?? timezone)
                    : '-'}
                </DescriptionItem>
                <DescriptionItem label={t('sessions.duration')}>
                  {formatDuration(data.startedAt, data.endedAt)}
                </DescriptionItem>
                <DescriptionItem label={t('sessions.energy')}>
                  {t('sessions.energyKwh', {
                    value: formatNumber(data.energyDeliveredWh / 1000, 2),
                  })}
                </DescriptionItem>
                {data.currency != null && data.cost == null && (
                  <DescriptionItem label={t('payments.cost')}>
                    {cost != null ? formatCents(cost, data.currency) : '-'}
                  </DescriptionItem>
                )}
              </DescriptionList>
              {data.cost != null && data.currency != null && (
                <SessionCostCard
                  cost={{ ...data.cost, tariffs: [] }}
                  currency={data.currency}
                  active={data.status === 'active'}
                />
              )}
              {data.currency != null && (data.prices ?? []).length > 0 && (
                <SessionPrices
                  prices={data.prices ?? []}
                  currency={data.currency}
                  timezone={data.siteTimezone ?? timezone}
                />
              )}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
