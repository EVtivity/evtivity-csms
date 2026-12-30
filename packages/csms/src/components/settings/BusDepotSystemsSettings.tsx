// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Settings > Integrations > Bus Depot Systems: the bus depot interface switch
// (`vdv463.enabled`), the WebSocket address for the vendor and the bus depot
// systems (VDV 463 depot management systems and ITCS). All-site users only;
// a system opens in place (`?depotSystem=<id>`).

import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, TableStateRow } from '@/components/ui/content-state';
import { IdText } from '@/components/ui/id-text';
import { FormField } from '@/components/ui/form-field';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { CreateButton } from '@/components/create-button';
import { DepotConnectionBadge } from '@/components/depot-systems/DepotConnectionBadge';
import { DepotPasswordDialog } from '@/components/depot-systems/DepotPasswordDialog';
import { DepotSystemCreateDialog } from '@/components/depot-systems/DepotSystemCreateDialog';
import { DepotSystemDetail } from '@/components/depot-systems/DepotSystemDetail';
import { useDepotSiteOptions } from '@/components/depot-systems/DepotSystemFields';
import {
  DEPOT_SYSTEMS_KEY,
  DEPOT_SYSTEM_REFRESH_MS,
  depotWebSocketUrl,
  type DepotSystemList,
} from '@/components/depot-systems/depot-system-types';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { API_BASE_URL } from '@/lib/config';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';

export const DEPOT_SYSTEM_PARAMS = ['depotSystem', 'depotTab'] as const;

/** The tab needs settings.integrations:read at every site (`settings-tabs.ts`), as the routes do. */
export function BusDepotSystemsSettings({
  settings,
}: {
  settings: Record<string, unknown> | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const canWrite = useHasPermission('settings.integrations:write');
  const [searchParams, setSearchParams] = useSearchParams();
  const selected = searchParams.get('depotSystem');

  function select(id: string | null): void {
    setSearchParams(
      () => {
        const next = new URLSearchParams(window.location.search);
        for (const p of DEPOT_SYSTEM_PARAMS) next.delete(p);
        if (id != null) next.set('depotSystem', id);
        return next;
      },
      { replace: id == null },
    );
  }

  if (selected != null && selected !== '') {
    return (
      <DepotSystemDetail
        id={selected}
        canWrite={canWrite}
        onBack={() => {
          select(null);
        }}
      />
    );
  }
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t('depotSystems.description')}</p>
      <InterfaceCard settings={settings} canWrite={canWrite} />
      <SystemList canWrite={canWrite} onSelect={select} />
    </div>
  );
}

function InterfaceCard({
  settings,
  canWrite,
}: {
  settings: Record<string, unknown> | undefined;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // The switch saves through PUT /v1/settings/:key: settings.system:write and every site.
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const canToggle = canWrite && canWriteSystem;
  const [state, setState] = useLoadedValues({ enabled: settings?.['vdv463.enabled'] === true });
  const { data } = useQuery({
    queryKey: DEPOT_SYSTEMS_KEY,
    queryFn: () => api.get<DepotSystemList>('/v1/depot-systems'),
  });
  const mutation = useMutation({
    mutationFn: (enabled: boolean) => api.put('/v1/settings/vdv463.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err: unknown, enabled: boolean) => {
      setState({ enabled: !enabled });
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });
  const connection = data?.connection;
  const webSocketUrl = connection != null ? depotWebSocketUrl(API_BASE_URL, connection.path) : '';

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('depotSystems.interfaceTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <SettingToggleRow
          label={t('depotSystems.interfaceEnabled')}
          description={t('depotSystems.interfaceEnabledHelp')}
          offDescription={t('depotSystems.interfaceEnabledOff')}
          checked={state.enabled}
          disabled={!canToggle || mutation.isPending}
          onCheckedChange={
            canToggle
              ? () => {
                  setState({ enabled: !state.enabled });
                  mutation.mutate(!state.enabled);
                }
              : undefined
          }
        />
        {connection != null && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
            <FormField
              id="depot-websocket-url"
              label={t('depotSystems.webSocketUrl')}
              help={t(
                webSocketUrl.startsWith('wss:')
                  ? 'depotSystems.webSocketUrlHelp'
                  : 'depotSystems.webSocketUrlHelpNoTls',
              )}
              as="group"
              className="min-w-0"
            >
              <IdText value={webSocketUrl} />
            </FormField>
            <FormField
              id="depot-subprotocol"
              label={t('depotSystems.subprotocol')}
              help={t('depotSystems.subprotocolHelp')}
              as="group"
              className="min-w-0"
            >
              <IdText value={connection.subprotocol} />
            </FormField>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SystemList({
  canWrite,
  onSelect,
}: {
  canWrite: boolean;
  onSelect: (id: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const [createOpen, setCreateOpen] = useState(false);
  const [credentials, setCredentials] = useState<{
    id: string;
    presystemId: string;
    password: string;
  } | null>(null);
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: DEPOT_SYSTEMS_KEY,
    queryFn: () => api.get<DepotSystemList>('/v1/depot-systems'),
    refetchInterval: DEPOT_SYSTEM_REFRESH_MS,
  });
  const { sites } = useDepotSiteOptions();
  const siteName = (id: string): string => sites.find((s) => s.id === id)?.name ?? id;
  const rows = data?.data ?? [];

  return (
    <>
      <TabPanel
        title={t('depotSystems.title')}
        description={t('depotSystems.listDescription')}
        actions={
          canWrite ? (
            <CreateButton
              access={canWrite}
              label={t('depotSystems.create')}
              onClick={() => {
                setCreateOpen(true);
              }}
            />
          ) : undefined
        }
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('depotSystems.name')}</TableHead>
                <TableHead>{t('depotSystems.systemId')}</TableHead>
                <TableHead>{t('depotSystems.type')}</TableHead>
                <TableHead>{t('depotSystems.depots')}</TableHead>
                <TableHead>{t('depotSystems.status')}</TableHead>
                <TableHead>{t('depotSystems.lastConnected')}</TableHead>
                <TableHead>{t('depotSystems.lastMessage')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableStateRow colSpan={7}>
                  <EmptyState>{t('depotSystems.empty')}</EmptyState>
                </TableStateRow>
              )}
              {rows.map((s) => (
                <TableRow
                  key={s.id}
                  className="cursor-pointer"
                  data-testid={`depot-system-row-${s.id}`}
                  onClick={() => {
                    onSelect(s.id);
                  }}
                >
                  <TableCell className="font-medium text-link wrap-anywhere">{s.name}</TableCell>
                  <TableCell className="font-mono text-xs wrap-anywhere">{s.presystemId}</TableCell>
                  <TableCell>{t(`depotSystems.types.${s.systemType}`)}</TableCell>
                  <TableCell className="wrap-anywhere">
                    {s.siteIds.map(siteName).join(', ')}
                  </TableCell>
                  <TableCell>
                    <DepotConnectionBadge system={s} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {s.lastConnectedAt != null
                      ? formatDateTime(s.lastConnectedAt, timezone)
                      : t('depotSystems.never')}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {s.lastMessageAt != null
                      ? formatDateTime(s.lastMessageAt, timezone)
                      : t('depotSystems.never')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </TabPanel>
      {canWrite && (
        <DepotSystemCreateDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          onCreated={(created) => {
            setCreateOpen(false);
            setCredentials({
              id: created.id,
              presystemId: created.presystemId,
              password: created.password,
            });
          }}
        />
      )}
      <DepotPasswordDialog
        credentials={credentials}
        onClose={() => {
          const id = credentials?.id;
          setCredentials(null);
          if (id != null) onSelect(id);
        }}
      />
    </>
  );
}
