// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ConfirmButton } from '@/components/confirm-button';
import { EntityLink } from '@/components/entity-link';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatNumber } from '@/lib/formatting';
import { formatDateTime } from '@/lib/timezone';

export interface ImplausibleSession {
  id: string;
  stationId: string;
  startedAt: string | null;
  endedAt: string | null;
  energyDeliveredWh: number | null;
  /** What the station reported that could not be right, null when nothing. */
  implausible?: 'time' | 'energy' | 'both' | 'rating' | null | undefined;
  implausibleDetails?:
    | {
        readingWh?: number;
        stationAt?: string;
        startArrivedAt?: string;
        ratedKw?: number;
        deliveredKw?: number;
        endReadingsFailed?: boolean;
        clockTooShort?: boolean;
        plugUnknown?: boolean;
        stopEnergyWh?: number;
      }
    | null
    | undefined;
  implausibleCheckedAt?: string | null | undefined;
}

/**
 * A session whose station sent values that cannot be right: what was wrong, what
 * was billed instead, and "Mark as Checked" (sessions:write).
 */
export function SessionCheckBillingCard({
  session,
  timezone,
}: {
  session: ImplausibleSession;
  timezone: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const check = useMutation({
    mutationFn: () => api.post(`/v1/sessions/${session.id}/check-billing`, {}),
    onSuccess: () => {
      toast({ title: t('sessions.checkBilling.marked'), variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (err) => {
      toast({
        title: t('sessions.checkBilling.failed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  if (session.implausible == null) return null;

  const { implausible } = session;
  const details = session.implausibleDetails ?? {};
  const number = (value: number): string => formatNumber(value, 1);
  // As the Energy of the session on the same page.
  const kwh = (wh: number): string => formatNumber(wh / 1000, 2);
  const time = (value: string | null): string =>
    value == null ? '-' : formatDateTime(value, timezone);
  const billed = kwh(session.energyDeliveredWh ?? 0);
  const checked = session.implausibleCheckedAt != null;

  return (
    <TabPanel
      data-testid="session-check-billing"
      title={t('sessions.checkBilling.title')}
      bodyClassName="space-y-2 text-sm"
      actions={
        !checked ? (
          <ConfirmButton
            access="sessions:write"
            label={t('sessions.checkBilling.button')}
            pending={check.isPending}
            onClick={() => {
              check.mutate();
            }}
          />
        ) : undefined
      }
    >
      <Badge variant={checked ? 'success' : 'warning'}>
        {checked ? t('sessions.checkBilling.checkedBadge') : t('sessions.checkBilling.badge')}
      </Badge>
      {(implausible === 'energy' || implausible === 'both') && (
        <p>
          {details.readingWh != null
            ? t('sessions.checkBilling.energy', {
                reading: kwh(details.readingWh),
                billed,
              })
            : details.endReadingsFailed === true
              ? t('sessions.checkBilling.endReadings', { billed })
              : details.stopEnergyWh != null
                ? t('sessions.checkBilling.stopEnergy', {
                    counted: kwh(details.stopEnergyWh),
                    billed,
                  })
                : details.clockTooShort === true
                  ? t('sessions.checkBilling.clockTooShort', { billed })
                  : details.plugUnknown === true
                    ? t('sessions.checkBilling.plugUnknown', { billed })
                    : t('sessions.checkBilling.energyUnknown', { billed })}
        </p>
      )}
      {details.startArrivedAt != null && (
        <p>
          {t('sessions.checkBilling.lateStart', {
            start: time(session.startedAt),
            end: time(session.endedAt),
            arrived: time(details.startArrivedAt),
          })}
        </p>
      )}
      {(implausible === 'time' || implausible === 'both') && details.stationAt != null && (
        <p>
          {t('sessions.checkBilling.time', {
            reported: time(details.stationAt),
            start: time(session.startedAt),
            end: time(session.endedAt),
          })}
        </p>
      )}
      {implausible === 'rating' && (
        <p>
          {t('sessions.checkBilling.rating', {
            delivered: number(details.deliveredKw ?? 0),
            rated: number(details.ratedKw ?? 0),
          })}{' '}
          <EntityLink
            to={`/stations/${session.stationId}?tab=connectors`}
            fallback={null}
            className="text-link hover:underline"
          >
            {t('sessions.checkBilling.openSetting')}
          </EntityLink>
        </p>
      )}
      {checked && (
        <p className="text-muted-foreground">
          {t('sessions.checkBilling.checkedAt', {
            time: time(session.implausibleCheckedAt ?? null),
          })}
        </p>
      )}
    </TabPanel>
  );
}
