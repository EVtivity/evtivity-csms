// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState } from 'react';
import { EntityLink } from '@/components/entity-link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pencil, RotateCcw } from 'lucide-react';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { RefreshButton } from '@/components/refresh-button';
import { UploadButton } from '@/components/upload-button';
import { COMPACT_BUTTON_LABEL } from '@/components/compact-button-label';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { isBootOwnedStationSetting } from '@evtivity/lib/station-data-plan';
import { EntityCombobox } from '@/components/entity-combobox';
import { SearchInput } from '@/components/search-input';
import { Pagination } from '@/components/ui/pagination';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { isStateCode, stationErrorText } from '@/lib/station-error-text';
import { useToast } from '@/components/ui/toast';
import { useCanSendOcppCommand } from '@/lib/ocpp-command-access';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { CancelButton } from '@/components/cancel-button';
import { FormField } from '@/components/ui/form-field';
import { SaveError } from '@/components/ui/field-error';
import { useHasPermission } from '@/lib/auth';
import { useListPage } from '@/hooks/use-list-page';

interface StationVariable {
  id: number;
  component: string;
  instance: string | null;
  evseId: number | null;
  connectorId: number | null;
  variable: string;
  variableInstance: string | null;
  value: string | null;
  attributeType: string;
  source: string;
}

interface ConfigTemplate {
  id: string;
  name: string;
  stationId: string | null;
}

interface PushResult {
  success: boolean;
  results: Array<{ component: string; variable: string; status: string }>;
}

/** The station took the value; with RebootRequired it holds after the next restart. */
const PUSHED_VALUE_VARIANTS: Partial<Record<string, 'success' | 'warning'>> = {
  Accepted: 'success',
  RebootRequired: 'warning',
};

interface Props {
  stationId: string;
  stationOcppId: string;
  isOnline: boolean;
  ocppProtocol: string | null;
}

/** A toolbar button label shown on phones and from 85rem, icon only (screen reader text) between. */

/** The sort keys of `GET /v1/stations/:id/variables` (`stationVariableListSort in the API`). */
export const STATION_VARIABLE_SORT_KEYS = [
  'component',
  'variable',
  'value',
  'attributeType',
  'source',
] as const;
export type StationVariableSortKey = (typeof STATION_VARIABLE_SORT_KEYS)[number];

export function StationConfigurationsTab({
  stationId,
  stationOcppId,
  isOnline,
  ocppProtocol,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const [search, setSearch] = useState('');
  const variablesListSort = useListSort(STATION_VARIABLE_SORT_KEYS, {
    attributeType: null,
    source: null,
  });
  // A new sort starts again at page 1.
  const variablesSort: ListSort<StationVariableSortKey> = {
    ...variablesListSort,
    toggle: (key) => {
      setPage(1);
      variablesListSort.toggle(key);
    },
  };

  // Pushing a configuration template needs settings.stationConfig:write;
  // the button is hidden without it.
  const canSend = useCanSendOcppCommand();
  const canPush = canSend('SetVariables');
  const canReadTemplates = useHasPermission('settings.stationConfig:read');
  const canReboot = canSend('Reset');
  // Refreshing reads the station's variables with a station command (stations:write).
  const canRefresh = useHasPermission('stations:write');

  const [spinning, setSpinning] = useState(false);
  const refreshMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: async () => {
      setSpinning(true);
      const minSpin = new Promise<void>((r) => setTimeout(r, 1000));
      const result = api.post(`/v1/stations/${stationId}/configurations/refresh`, {});
      await Promise.all([result, minSpin]);
      return result;
    },
    onSettled: () => {
      setTimeout(() => {
        setSpinning(false);
        void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'configurations'] });
      }, 3000);
    },
  });
  const isRefreshing = refreshMutation.isPending || spinning;

  // Push config dialog state
  const [pushDialogOpen, setPushDialogOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<ConfigTemplate | null>(null);
  const [pushResult, setPushResult] = useState<PushResult | null>(null);
  const [rebootConfirmOpen, setRebootConfirmOpen] = useState(false);
  // The station saved every value, some only for its next restart.
  const waitsForRestart =
    pushResult?.success === true && pushResult.results.some((r) => r.status === 'RebootRequired');

  const isOcpp16 = ocppProtocol === 'ocpp1.6';

  // What the station can take: the general templates of its OCPP version and its own.
  const templateParams = { forStation: stationId, ocppVersion: isOcpp16 ? '1.6' : '2.1' };

  // Its own template comes first and is picked when the dialog opens.
  const { data: firstTemplate } = useQuery({
    queryKey: ['config-templates', 'station-default', templateParams],
    queryFn: () =>
      api.get<{ data: ConfigTemplate[] }>(
        `/v1/config-templates?${new URLSearchParams({ ...templateParams, limit: '1' }).toString()}`,
      ),
    // Only a person who can push needs it, and the list has its own permission.
    enabled: canPush && canReadTemplates,
  });
  const defaultTemplate = firstTemplate?.data.find((tpl) => tpl.stationId === stationId) ?? null;

  const pushMutation = useMutation({
    mutationFn: (templateId: string) =>
      api.post<PushResult>(`/v1/stations/${stationId}/configurations/push`, { templateId }),
    onMutate: () => {
      setPushResult(null);
    },
    onSuccess: (result) => {
      setPushResult(result);
      if (result.success) {
        toast({ title: t('common.success') });
      }
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'configurations'] });
    },
  });

  const rebootMutation = useMutation({
    mutationFn: async () => {
      const path = isOcpp16 ? '/v1/ocpp/commands/v16/Reset' : '/v1/ocpp/commands/v21/Reset';
      const payload = isOcpp16
        ? { stationId: stationOcppId, type: 'Soft' }
        : { stationId: stationOcppId, type: 'OnIdle' };
      const result = await api.post<{
        status?: string;
        response?: { status?: string };
      }>(path, payload);
      const ocppStatus = result.response?.status;
      if (ocppStatus != null && ocppStatus !== 'Accepted' && ocppStatus !== 'Scheduled') {
        throw new Error(t('stations.rebootRejectedStatus', { status: ocppStatus }));
      }
      return result;
    },
    onSuccess: () => {
      toast({ title: t('stations.rebootSuccess'), variant: 'success' });
      setRebootConfirmOpen(false);
    },
    onError: (err) => {
      const message = getErrorMessage(err, t, 'stations.rebootFailed');
      toast({ title: t('stations.rebootFailed'), description: message, variant: 'destructive' });
    },
  });

  function handleOpenPush(): void {
    setPushDialogOpen(true);
    setSelectedTemplate(defaultTemplate);
    setPushResult(null);
    pushMutation.reset();
  }

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [
      'stations',
      stationId,
      'configurations',
      page,
      limit,
      search,
      variablesListSort.params,
    ],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (search !== '') params.set('search', search);
      for (const [key, value] of Object.entries(variablesListSort.params)) params.set(key, value);
      return api.get<{ data: StationVariable[]; total: number }>(
        `/v1/stations/${stationId}/variables?${params.toString()}`,
      );
    },
  });

  const totalPages = pageCount(data?.total ?? 0);
  const refreshLabel = isRefreshing
    ? t('stations.refreshing')
    : t('stations.refreshConfigurations');

  return (
    <>
      <TabPanel
        title={t('stations.configurations')}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        isEmpty={data == null || data.data.length === 0}
        emptyMessage={t(search !== '' ? 'common.noSearchMatches' : 'stations.noConfigurations')}
        actionsPosition="fill"
        actions={
          // One row from sm: the search field takes the room the buttons leave (at least
          // 10rem). Below 85rem the three labels do not fit next to it with the sidebar
          // open, so the buttons show their icon only there (label kept for screen
          // readers and as the tooltip). On phones each control takes its own row.
          <div
            className="flex w-full flex-wrap items-center gap-2 sm:justify-end"
            data-testid="station-configurations-toolbar"
          >
            <SearchInput
              value={search}
              onDebouncedChange={(v) => {
                setSearch(v);
                setPage(1);
              }}
              placeholder={t('common.search')}
              className="w-full sm:w-auto sm:min-w-40 sm:flex-1"
            />
            {canRefresh && (
              <RefreshButton
                label={refreshLabel}
                size="sm"
                compact
                className="grow sm:grow-0"
                disabled={!isOnline}
                isPending={isRefreshing}
                onClick={() => {
                  refreshMutation.mutate();
                }}
              />
            )}
            {defaultTemplate != null && (
              <EntityLink
                fallback={null}
                to={`/station-configurations/${defaultTemplate.id}`}
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'grow sm:grow-0')}
                title={t('stations.editStationConfiguration')}
              >
                <Pencil className="h-4 w-4" />
                <span className={COMPACT_BUTTON_LABEL}>
                  {t('stations.editStationConfiguration')}
                </span>
              </EntityLink>
            )}
            {canPush && (
              <UploadButton
                access={canPush}
                label={t('stations.pushConfiguration')}
                size="sm"
                compact
                className="grow sm:grow-0"
                disabled={!isOnline}
                onClick={handleOpenPush}
              />
            )}
          </div>
        }
      >
        <>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableTableHead sortKey="component" sort={variablesSort}>
                    {t('stations.component')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="variable" sort={variablesSort}>
                    {t('stations.variable')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="value" sort={variablesSort}>
                    {t('common.value')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="attributeType" sort={variablesSort}>
                    {t('common.type')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="source" sort={variablesSort}>
                    {t('common.source')}
                  </SortableTableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.data ?? []).map((v) => (
                  <TableRow key={v.id}>
                    <TableCell className="text-xs">
                      {v.component}
                      {v.instance != null ? ` (${v.instance})` : ''}
                      {v.evseId != null ? ` EVSE ${String(v.evseId)}` : ''}
                      {v.connectorId != null ? ` Con ${String(v.connectorId)}` : ''}
                    </TableCell>
                    <TableCell className="text-xs">
                      {v.variable}
                      {v.variableInstance != null ? ` (${v.variableInstance})` : ''}
                      {isBootOwnedStationSetting(ocppProtocol, v.component, v.variable) && (
                        <Tooltip content={t('dataPlan.fromDataPlanHint')}>
                          <Badge variant="outline" className="ml-2">
                            {t('dataPlan.fromDataPlan')}
                          </Badge>
                        </Tooltip>
                      )}
                    </TableCell>
                    <TableCell className="text-xs max-w-xs truncate">{v.value ?? '-'}</TableCell>
                    <TableCell className="text-xs">{v.attributeType}</TableCell>
                    <TableCell className="text-xs">{v.source}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </>
      </TabPanel>

      {/* Push Configuration dialog */}
      {canPush && (
        <Dialog open={pushDialogOpen} onOpenChange={setPushDialogOpen}>
          <DialogContent className="max-w-[95vw] md:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('stations.pushConfiguration')}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-4">
              <FormField
                id="push-config-template-select"
                label={t('stations.selectConfigTemplate')}
              >
                <EntityCombobox<ConfigTemplate>
                  id="push-config-template-select"
                  value={selectedTemplate?.id ?? ''}
                  valueLabel={selectedTemplate?.name}
                  onChange={(_id, template) => {
                    setSelectedTemplate(template);
                    setPushResult(null);
                    pushMutation.reset();
                  }}
                  placeholder={t('stations.selectConfigTemplate')}
                  source="/station-configurations"
                  queryKey="config-templates"
                  listPath="/v1/config-templates"
                  listParams={templateParams}
                  getLabel={(template) => template.name}
                />
              </FormField>
              {/* A refused push (station offline, a template of another OCPP version, a
                  credential variable) says why. */}
              <SaveError error={pushMutation.error} />
              {pushResult != null && (
                <div className="grid gap-2">
                  <span className="text-sm font-medium">{t('stations.pushConfigResult')}:</span>
                  <div className="flex items-center gap-2 flex-wrap">
                    {waitsForRestart ? (
                      <Badge variant="warning" className="w-fit">
                        {stateText(t, 'RebootRequired')}
                      </Badge>
                    ) : (
                      <Badge
                        variant={pushResult.success ? 'success' : 'destructive'}
                        className="w-fit"
                      >
                        {t(
                          pushResult.success
                            ? 'configTemplates.accepted'
                            : 'configTemplates.rejected',
                        )}
                      </Badge>
                    )}
                    {canReboot && pushResult.success && isOnline && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setRebootConfirmOpen(true);
                        }}
                      >
                        <RotateCcw className="h-4 w-4" />
                        {t('stations.rebootStation')}
                      </Button>
                    )}
                  </div>
                  {pushResult.results.length > 0 && (
                    <div className="overflow-x-auto max-h-60">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            {!isOcpp16 && <TableHead>{t('stations.component')}</TableHead>}
                            <TableHead>{t('stations.variable')}</TableHead>
                            <TableHead>{t('common.status')}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {pushResult.results.map((r, idx) => (
                            <TableRow key={idx}>
                              {!isOcpp16 && (
                                <TableCell className="text-xs">{r.component}</TableCell>
                              )}
                              <TableCell className="text-xs">{r.variable}</TableCell>
                              <TableCell>
                                {isStateCode(r.status) ? (
                                  <Badge variant={PUSHED_VALUE_VARIANTS[r.status] ?? 'destructive'}>
                                    {stateText(t, r.status)}
                                  </Badge>
                                ) : (
                                  <span className="text-xs text-destructive">
                                    {stationErrorText(t, r.status)}
                                  </span>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>
              )}
            </div>
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setPushDialogOpen(false);
                }}
              />
              <Button
                className="relative"
                disabled={selectedTemplate == null || pushMutation.isPending}
                onClick={() => {
                  if (selectedTemplate != null) pushMutation.mutate(selectedTemplate.id);
                }}
              >
                <ButtonPendingLabel pending={pushMutation.isPending}>
                  {t('stations.pushConfiguration')}
                </ButtonPendingLabel>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <ConfirmDialog
        open={rebootConfirmOpen}
        onOpenChange={setRebootConfirmOpen}
        variant="default"
        title={t('stations.rebootStation')}
        description={t('stations.confirmRebootStation', { stationId: stationOcppId })}
        confirmLabel={t('stations.rebootStation')}
        isPending={rebootMutation.isPending}
        onConfirm={() => {
          rebootMutation.mutate();
        }}
      />
    </>
  );
}
