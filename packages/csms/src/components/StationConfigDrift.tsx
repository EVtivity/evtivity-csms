// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PushButton } from '@/components/push-button';
import { SaveError } from '@/components/ui/field-error';
import { StatusMessage } from '@/components/saved-message';
import { EntityLink } from '@/components/entity-link';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api, getApiErrorCode } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';

/** A value can be a long list without spaces: it wraps inside its column. */
const VALUE_CELL = 'min-w-52 max-w-xs whitespace-normal wrap-anywhere text-xs';

interface ConfigDriftItem {
  templateId: string;
  templateName: string;
  component: string;
  variable: string;
  variableInstance: string | null;
  expectedValue: string;
  /** Null when the CSMS has never read the setting from the station. */
  actualValue: string | null;
}

interface StationConfigDriftProps {
  stationId: string;
  ocppProtocol: string | null;
  isOnline: boolean;
}

/**
 * The settings of a station that differ from the configuration templates that target it.
 * Shows nothing while every setting matches or no template targets the station.
 */
export function StationConfigDrift({
  stationId,
  ocppProtocol,
  isOnline,
}: StationConfigDriftProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canRead = useHasPermission('settings.stationConfig:read');
  const {
    data,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    // Under the key of the Configurations tab, so whatever refreshes the tab refreshes this too.
    queryKey: ['stations', stationId, 'configurations', 'drift'],
    queryFn: () => api.get<ConfigDriftItem[]>(`/v1/stations/${stationId}/config-drift`),
    enabled: canRead,
    // An edited template changes the result too: ask again each time the tab opens.
    staleTime: 0,
  });

  const push = useMutation({
    mutationFn: ({ templateId }: { templateId: string; name: string }) =>
      api.post<{ pushId: string }>(`/v1/config-templates/${templateId}/push`, { stationId }),
    onSuccess: ({ pushId }) => {
      // Nobody took it: the station went offline or changed since the page was read.
      if (pushId === '') void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
    },
  });

  if (!canRead) return null;
  if (!isError && (data == null || data.length === 0)) return null;

  const items = data ?? [];
  const templates = [...new Map(items.map((item) => [item.templateId, item.templateName]))];
  const notReported = items.filter((item) => item.actualValue == null).length;
  const different = items.length - notReported;
  // OCPP 1.6 settings are flat keys without a component.
  const showComponent = ocppProtocol !== 'ocpp1.6';

  return (
    <TabPanel
      title={t('stations.configDrift.title')}
      description={t('stations.configDrift.description')}
      isError={isError}
      onRetry={() => {
        void refetch();
      }}
      bodyClassName="space-y-4"
    >
      <div className="space-y-1 text-sm">
        {different > 0 && <p>{t('stations.configDrift.different', { count: different })}</p>}
        {notReported > 0 && (
          <p className="text-muted-foreground">
            {t('stations.configDrift.notReportedCount', { count: notReported })}
          </p>
        )}
      </div>
      {/* One button per template that differs: it sends the whole template to this station. */}
      <div className="flex flex-wrap items-center gap-2">
        {templates.map(([templateId, name]) => (
          <PushButton
            key={templateId}
            access="settings.stationConfig:write"
            label={t('stations.configDrift.send', { template: name })}
            pending={push.isPending && push.variables.templateId === templateId}
            disabled={!isOnline || push.isPending}
            onClick={() => {
              push.mutate({ templateId, name });
            }}
          />
        ))}
        {!isOnline && (
          <p className="text-sm text-muted-foreground">{t('stations.configDrift.sendOffline')}</p>
        )}
      </div>
      {push.isError &&
        (getApiErrorCode(push.error) === 'TEMPLATE_NOT_FOUND' ? (
          <SaveError>
            {t('stations.configDrift.templateGone', { template: push.variables.name })}
          </SaveError>
        ) : (
          <SaveError error={push.error} />
        ))}
      {push.data?.pushId === '' && (
        <StatusMessage tone="error">{t('stations.configDrift.notSent')}</StatusMessage>
      )}
      {push.data?.pushId != null && push.data.pushId !== '' && (
        <p className="text-sm" role="status">
          {t('stations.configDrift.sent')}{' '}
          <EntityLink
            to={`/station-configuration-pushes/${push.data.pushId}`}
            className="text-link hover:underline"
          >
            {t('stations.configDrift.sentResult')}
          </EntityLink>
        </p>
      )}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              {showComponent && <TableHead>{t('stations.component')}</TableHead>}
              <TableHead>{t('stations.variable')}</TableHead>
              <TableHead>{t('stations.configDrift.templateValue')}</TableHead>
              <TableHead>{t('stations.configDrift.stationValue')}</TableHead>
              <TableHead>{t('stations.configDrift.template')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow
                key={JSON.stringify([
                  item.templateId,
                  item.component,
                  item.variable,
                  item.variableInstance,
                ])}
              >
                {showComponent && <TableCell className="text-xs">{item.component}</TableCell>}
                <TableCell className="text-xs">
                  {item.variable}
                  {item.variableInstance != null ? ` (${item.variableInstance})` : ''}
                </TableCell>
                <TableCell className={VALUE_CELL}>{item.expectedValue}</TableCell>
                <TableCell className={VALUE_CELL}>
                  {item.actualValue ?? (
                    <span className="text-muted-foreground">
                      {t('stations.configDrift.notReported')}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-xs">
                  <EntityLink
                    to={`/station-configurations/${item.templateId}`}
                    className="text-link hover:underline"
                  >
                    {item.templateName}
                  </EntityLink>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </TabPanel>
  );
}
