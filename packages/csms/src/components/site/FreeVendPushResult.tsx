// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Info } from 'lucide-react';
import { EntityLink } from '@/components/entity-link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { api } from '@/lib/api';
import { stationErrorText } from '@/lib/station-error-text';
import { useHasPermission } from '@/lib/auth';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

/** The stations named here; the push page lists every one. */
const NAMED_STATIONS = 10;

interface Push {
  id: string;
  stationCount: number;
  acceptedCount: number;
  rejectedCount: number;
  failedCount: number;
  pendingCount: number;
  createdAt: string;
}

/** The template of one OCPP version, as pushed for the switch position. */
interface PushedTemplate {
  id: string | null | undefined;
  version: string;
}

interface PushStation {
  id: number;
  stationId: string;
  stationName: string;
  status: 'pending' | 'accepted' | 'rejected' | 'failed';
  errorInfo: string | null;
}

/**
 * What the stations answered to the last Free Vend switch: the switch above
 * says what the site wants, this says which stations do it. One push per OCPP
 * version; the templates are those of the switch position.
 */
export function FreeVendPushResult({
  enabled,
  templates,
}: {
  enabled: boolean;
  templates: readonly PushedTemplate[];
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const canRead = useHasPermission('settings.stationConfig:read');
  const pushed = templates.flatMap(({ id, version }) => (id != null ? [{ id, version }] : []));
  const ids = pushed.map((template) => template.id);

  const { data: pushes } = useQuery({
    queryKey: ['config-template-pushes', 'free-vend', ...ids],
    queryFn: async () => {
      const latest = await Promise.all(
        pushed.map(async ({ id, version }) => {
          const list = await api.get<{ data: Push[] }>(`/v1/config-templates/${id}/pushes?limit=1`);
          return list.data.map((push) => ({ ...push, version }));
        }),
      );
      return Promise.all(
        latest.flat().map(async (push) => ({
          ...push,
          stations: (
            await api.get<{ stations: PushStation[] }>(
              `/v1/config-template-pushes/${push.id}?limit=${String(NAMED_STATIONS)}&sort=status&order=desc`,
            )
          ).stations,
        })),
      );
    },
    enabled: canRead && ids.length > 0,
    refetchInterval: (query) =>
      query.state.data?.some((push) => push.pendingCount > 0) === true ? 3000 : false,
  });

  if (pushes == null || pushes.length === 0) return null;
  const sum = (key: 'stationCount' | 'acceptedCount' | 'pendingCount'): number =>
    pushes.reduce((total, push) => total + push[key], 0);
  const total = sum('stationCount');
  const pending = sum('pendingCount');
  const notSet = total - sum('acceptedCount') - pending;
  const affected = pushes
    .flatMap((push) => push.stations)
    .filter((station) => station.status === 'rejected' || station.status === 'failed');
  const sentAt = pushes.map((push) => push.createdAt).sort()[pushes.length - 1] ?? '';

  return (
    <Alert
      variant={notSet > 0 ? 'warning' : 'info'}
      className="mt-3 items-start"
      role="status"
      data-testid="free-vend-push-result"
    >
      {notSet > 0 ? <AlertTriangle className="h-4 w-4" /> : <Info className="h-4 w-4" />}
      <AlertDescription className="space-y-2">
        <p>
          {notSet > 0
            ? t(enabled ? 'sites.freeVendRefusedOn' : 'sites.freeVendRefusedOff', {
                refused: notSet,
                count: total,
              })
            : pending > 0
              ? t('sites.freeVendWaiting', { pending, count: total })
              : t('sites.freeVendAllSet', { total })}
        </p>
        {affected.length > 0 && (
          <ul className="space-y-1">
            {affected.slice(0, NAMED_STATIONS).map((station) => (
              <li key={station.id}>
                <EntityLink
                  to={`/stations/${station.stationId}`}
                  className="text-link hover:underline"
                >
                  {station.stationName}
                </EntityLink>
                {station.errorInfo != null && `: ${stationErrorText(t, station.errorInfo)}`}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          {t('sites.freeVendSentAt', { time: formatDateTime(sentAt, timezone) })}
          {pushes.map((push) => (
            <EntityLink
              key={push.id}
              to={`/station-configuration-pushes/${push.id}`}
              className="ml-2 text-link hover:underline"
            >
              {pushes.length > 1
                ? t('sites.freeVendShowPushVersion', { version: push.version })
                : t('sites.freeVendShowPush')}
            </EntityLink>
          ))}
        </p>
      </AlertDescription>
    </Alert>
  );
}
