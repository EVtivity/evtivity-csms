// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState } from 'react';
import { EntityLink } from '@/components/entity-link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Eye, Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { Badge } from '@/components/ui/badge';
import { RefreshButton } from '@/components/refresh-button';
import { PushButton } from '@/components/push-button';
import { RemoveButton } from '@/components/remove-button';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { EntityCombobox } from '@/components/entity-combobox';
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
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { formatDateTime } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { uiLocale } from '@/lib/formatting';
import { compositeScheduleAnchor, ocppProfileId } from '@/lib/charging-profile-display';
import { useHasPermission } from '@/lib/auth';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { ViewIconButton } from '@/components/view-icon-button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { EmptyState } from '@/components/ui/content-state';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { stationErrorText } from '@/lib/station-error-text';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';

interface ChargingProfile {
  id: number;
  source: string;
  evseId: number | null;
  chargingLimitSource: string | null;
  profileData: Record<string, unknown>;
  sentAt: string | null;
  reportedAt: string | null;
  createdAt: string;
  templateId: string | null;
  templateName: string | null;
}

interface ChargingProfileTemplate {
  id: string;
  name: string;
  profilePurpose: string;
}

function templateLabel(template: ChargingProfileTemplate): string {
  return `${template.name} (${template.profilePurpose})`;
}

interface CompositeSchedulePeriod {
  startPeriod: number;
  limit: number;
  numberPhases?: number;
}

// OCPP 2.1 GetCompositeScheduleResponse. The OCPP server returns a 1.6
// station's answer in this shape too.
interface CompositeResponse {
  status?: string;
  schedule?: {
    evseId?: number;
    chargingSchedulePeriod?: CompositeSchedulePeriod[];
    chargingRateUnit?: string;
    duration?: number;
    scheduleStart?: string;
  };
}

interface Props {
  stationId: string;
  timezone: string;
  isOnline: boolean;
  ocppProtocol: string | null;
}

/** The sort keys of `GET /v1/stations/:id/charging-profiles` (`stationChargingProfileListSort in the API`). */
export const STATION_CHARGING_PROFILE_SORT_KEYS = [
  'source',
  'evseId',
  'chargingLimitSource',
  'template',
  'createdAt',
] as const;
export type StationChargingProfileSortKey = (typeof STATION_CHARGING_PROFILE_SORT_KEYS)[number];

export function StationChargingProfilesTab({
  stationId,
  timezone,
  isOnline,
  ocppProtocol,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const profilesListSort = useListSort(STATION_CHARGING_PROFILE_SORT_KEYS, {
    source: {
      csms_set: t('stations.profileSourceCsms'),
      station_reported: t('stations.profileSourceStation'),
    },
    chargingLimitSource: null,
  });
  // A new sort starts again at page 1.
  const profilesSort: ListSort<StationChargingProfileSortKey> = {
    ...profilesListSort,
    toggle: (key) => {
      setPage(1);
      profilesListSort.toggle(key);
    },
  };
  const profilesSortQuery = new URLSearchParams(profilesListSort.params).toString();

  // Refresh spinning state
  const [spinning, setSpinning] = useState(false);

  // Dialog states
  const [pushDialogOpen, setPushDialogOpen] = useState(false);
  const [compositeDialogOpen, setCompositeDialogOpen] = useState(false);
  const [clearAllDialogOpen, setClearAllDialogOpen] = useState(false);
  const [clearProfileId, setClearProfileId] = useState<number | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [selectedTemplateLabel, setSelectedTemplateLabel] = useState('');
  const [pushResult, setPushResult] = useState<{
    success: boolean;
    status: string;
    errorInfo?: string;
  } | null>(null);
  const [viewProfile, setViewProfile] = useState<ChargingProfile | null>(null);

  const isOcpp16 = ocppProtocol === 'ocpp1.6';

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['stations', stationId, 'charging-profiles', page, limit, profilesListSort.params],
    queryFn: () =>
      api.get<{ data: ChargingProfile[]; total: number; loadManaged?: boolean }>(
        `/v1/stations/${stationId}/charging-profiles?page=${String(page)}&limit=${String(limit)}${profilesSortQuery === '' ? '' : `&${profilesSortQuery}`}`,
      ),
  });

  const totalPages = pageCount(data?.total ?? 0);

  // The charging profile commands need smartCharging:write.
  const canManageProfiles = useHasPermission('smartCharging:write');

  // Refresh mutation
  const refreshMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: async () => {
      setSpinning(true);
      const minSpin = new Promise<void>((r) => setTimeout(r, 1000));
      const result = api.post(`/v1/stations/${stationId}/charging-profiles/refresh`, {});
      await Promise.all([result, minSpin]);
      return result;
    },
    onSettled: () => {
      setTimeout(() => {
        setSpinning(false);
        void queryClient.invalidateQueries({
          queryKey: ['stations', stationId, 'charging-profiles'],
        });
      }, 3000);
    },
  });
  const isRefreshing = refreshMutation.isPending || spinning;

  // Push mutation
  const pushMutation = useMutation({
    mutationFn: (templateId: string) =>
      api.post<{ success: boolean; status: string; errorInfo?: string }>(
        `/v1/stations/${stationId}/charging-profiles/push`,
        { templateId },
      ),
    onMutate: () => {
      setPushResult(null);
    },
    onSuccess: (result) => {
      setPushResult(result);
      void queryClient.invalidateQueries({
        queryKey: ['stations', stationId, 'charging-profiles'],
      });
    },
  });

  // Composite mutation
  const compositeMutation = useMutation({
    mutationFn: () =>
      api.post<CompositeResponse>(`/v1/stations/${stationId}/charging-profiles/composite`, {
        evseId: 0,
        duration: 86400,
      }),
  });

  // Clear mutation
  const clearMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (body: Record<string, unknown>) =>
      api.post(`/v1/stations/${stationId}/charging-profiles/clear`, body),
    onSuccess: () => {
      toast({ title: t('common.success') });
    },
    // Also after a refusal: another person may have cleared the profile meanwhile.
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: ['stations', stationId, 'charging-profiles'],
      });
    },
  });

  function handleOpenComposite(): void {
    setCompositeDialogOpen(true);
    compositeMutation.mutate();
  }

  function handleOpenPush(): void {
    setPushDialogOpen(true);
    setSelectedTemplateId('');
    setSelectedTemplateLabel('');
    setPushResult(null);
  }

  const compositeSchedule = compositeMutation.data;
  const periods = compositeSchedule?.schedule?.chargingSchedulePeriod ?? [];

  return (
    <>
      <TabPanel
        title={t('stations.smartChargingTab')}
        description={t('stations.smartChargingDescription')}
      />
      <TabPanel
        title={t('stations.chargingProfiles')}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        isEmpty={data == null || data.data.length === 0}
        emptyMessage={t('stations.noChargingProfiles')}
        actions={
          canManageProfiles ? (
            <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
              <DisabledWithReason reason={t('stations.notSupportedOcpp16')} active={isOcpp16}>
                <RefreshButton
                  label={t('stations.refreshProfiles')}
                  pending={isRefreshing}
                  disabled={!isOnline || isOcpp16}
                  isPending={isRefreshing}
                  onClick={() => {
                    refreshMutation.mutate();
                  }}
                />
              </DisabledWithReason>
              <PushButton
                access="smartCharging:write"
                label={t('stations.pushChargingProfile')}
                disabled={!isOnline}
                onClick={handleOpenPush}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!isOnline}
                onClick={handleOpenComposite}
              >
                <Eye className="h-4 w-4" />
                {t('stations.viewComposite')}
              </Button>
              <RemoveButton
                access="smartCharging:write"
                label={t('stations.clearAllProfiles')}
                disabled={!isOnline}
                onClick={() => {
                  setClearAllDialogOpen(true);
                }}
              />
            </div>
          ) : undefined
        }
      >
        <>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableTableHead sortKey="source" sort={profilesSort}>
                    {t('common.source')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="evseId" sort={profilesSort}>
                    EVSE
                  </SortableTableHead>
                  <SortableTableHead sortKey="chargingLimitSource" sort={profilesSort}>
                    {t('stations.limitSource')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="template" sort={profilesSort}>
                    {t('smartCharging.template')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="createdAt" sort={profilesSort}>
                    {t('common.created')}
                  </SortableTableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.data ?? []).map((profile) => (
                  <TableRow key={profile.id}>
                    <TableCell>
                      <Badge variant={profile.source === 'csms_set' ? 'default' : 'secondary'}>
                        {profile.source === 'csms_set'
                          ? t('stations.profileSourceCsms')
                          : t('stations.profileSourceStation')}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">
                      {profile.evseId != null ? String(profile.evseId) : t('common.na')}
                    </TableCell>
                    <TableCell className="text-xs">
                      {profile.chargingLimitSource ?? t('common.na')}
                    </TableCell>
                    <TableCell className="text-xs">
                      {profile.templateId != null ? (
                        <EntityLink
                          to={`/smart-charging/${profile.templateId}`}
                          className="text-link hover:underline"
                        >
                          {profile.templateName ?? t('common.unnamedTemplate')}
                        </EntityLink>
                      ) : (
                        t('common.na')
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {formatDateTime(profile.createdAt, timezone)}
                    </TableCell>
                    <TableCell className="text-right">
                      <ViewIconButton
                        title={t('common.view')}
                        onClick={() => {
                          setViewProfile(profile);
                        }}
                      />
                      {canManageProfiles && (
                        <RemoveIconButton
                          access="smartCharging:write"
                          title={t('stations.clearProfile')}
                          subject={String(ocppProfileId(profile) ?? '')}
                          disabled={!isOnline || ocppProfileId(profile) == null}
                          onClick={() => {
                            const ocppId = ocppProfileId(profile);
                            if (ocppId != null) setClearProfileId(ocppId);
                          }}
                        />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </>
      </TabPanel>

      {/* Clear All Profiles confirm dialog */}
      <ConfirmDialog
        open={clearAllDialogOpen}
        onOpenChange={setClearAllDialogOpen}
        title={t('stations.clearAllProfiles')}
        description={t('stations.confirmClearAllProfiles')}
        confirmLabel={t('stations.clearAllProfiles')}
        variant="destructive"
        isPending={clearMutation.isPending}
        onConfirm={() => {
          clearMutation.mutate({});
          setClearAllDialogOpen(false);
        }}
      />

      {/* Clear single profile confirm dialog */}
      <ConfirmDialog
        open={clearProfileId != null}
        onOpenChange={(open) => {
          if (!open) setClearProfileId(null);
        }}
        title={t('stations.clearProfile')}
        description={t('stations.confirmClearProfile')}
        confirmLabel={t('stations.clearProfile')}
        variant="destructive"
        isPending={clearMutation.isPending}
        onConfirm={() => {
          if (clearProfileId != null) {
            clearMutation.mutate({ chargingProfileId: clearProfileId });
          }
          setClearProfileId(null);
        }}
      />

      {/* Push Charging Profile dialog */}
      {canManageProfiles && (
        <Dialog open={pushDialogOpen} onOpenChange={setPushDialogOpen}>
          <DialogContent className="max-w-[95vw] md:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('stations.pushChargingProfile')}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-4">
              {data?.loadManaged === true && (
                <Alert variant="info">
                  <Info className="h-4 w-4" />
                  <AlertDescription>{t('stations.pushLoadManagedHint')}</AlertDescription>
                </Alert>
              )}
              <FormField id="push-template-select" label={t('stations.selectTemplate')}>
                <EntityCombobox<ChargingProfileTemplate>
                  id="push-template-select"
                  value={selectedTemplateId}
                  valueLabel={selectedTemplateLabel}
                  onChange={(id, template) => {
                    setSelectedTemplateId(id);
                    setSelectedTemplateLabel(template == null ? '' : templateLabel(template));
                    setPushResult(null);
                  }}
                  placeholder={t('stations.selectTemplate')}
                  source="/smart-charging"
                  queryKey="smart-charging-templates"
                  listPath="/v1/smart-charging/templates"
                  listParams={{ ocppVersion: isOcpp16 ? '1.6' : '2.1', sort: 'name' }}
                  getLabel={templateLabel}
                />
              </FormField>
              {/* A refused push (offline station, an id the station reserves for its external
                  constraints) says why. */}
              <SaveError error={pushMutation.error} />
              {pushResult != null && (
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">{t('stations.pushResult')}:</span>
                  <Badge variant={pushResult.success ? 'success' : 'destructive'}>
                    {stateText(t, pushResult.status)}
                  </Badge>
                  {/* A bare answer is the state itself: said once. */}
                  {pushResult.errorInfo != null && pushResult.errorInfo !== pushResult.status && (
                    <span className="text-xs text-muted-foreground">
                      {stationErrorText(t, pushResult.errorInfo)}
                    </span>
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
                disabled={selectedTemplateId === '' || pushMutation.isPending}
                onClick={() => {
                  pushMutation.mutate(selectedTemplateId);
                }}
              >
                <ButtonPendingLabel pending={pushMutation.isPending}>
                  {t('stations.pushChargingProfile')}
                </ButtonPendingLabel>
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* View raw profile JSON dialog */}
      <Dialog
        open={viewProfile != null}
        onOpenChange={(open) => {
          if (!open) setViewProfile(null);
        }}
      >
        <DialogContent className="max-w-[95vw] md:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('stations.chargingProfileDetails')}</DialogTitle>
          </DialogHeader>
          {viewProfile != null && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-sm">
                <div>
                  <span className="text-muted-foreground">{t('common.source')}: </span>
                  <Badge
                    variant={viewProfile.source === 'csms_set' ? 'default' : 'secondary'}
                    className="ml-1"
                  >
                    {viewProfile.source === 'csms_set'
                      ? t('stations.profileSourceCsms')
                      : t('stations.profileSourceStation')}
                  </Badge>
                </div>
                <div>
                  <span className="text-muted-foreground">EVSE: </span>
                  {viewProfile.evseId != null ? String(viewProfile.evseId) : t('common.na')}
                </div>
                <div>
                  <span className="text-muted-foreground">{t('stations.limitSource')}: </span>
                  {viewProfile.chargingLimitSource ?? t('common.na')}
                </div>
                <div>
                  <span className="text-muted-foreground">{t('smartCharging.template')}: </span>
                  {viewProfile.templateId != null ? (
                    <EntityLink
                      to={`/smart-charging/${viewProfile.templateId}`}
                      className="text-link hover:underline"
                    >
                      {viewProfile.templateName ?? t('common.unnamedTemplate')}
                    </EntityLink>
                  ) : (
                    t('common.na')
                  )}
                </div>
              </div>
              <pre className="overflow-x-auto rounded-md bg-muted p-4 text-xs font-mono max-h-[60vh]">
                {JSON.stringify(viewProfile.profileData, null, 2)}
              </pre>
            </div>
          )}
          <DialogFooter>
            {viewProfile != null && (
              <CopyButton
                value={JSON.stringify(viewProfile.profileData, null, 2)}
                text={t('common.copy')}
                size="default"
              />
            )}
            <Button
              onClick={() => {
                setViewProfile(null);
              }}
            >
              {t('common.close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Composite Schedule dialog */}
      {canManageProfiles && (
        <Dialog open={compositeDialogOpen} onOpenChange={setCompositeDialogOpen}>
          <DialogContent className="max-w-[95vw] md:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{t('stations.viewComposite')}</DialogTitle>
            </DialogHeader>
            {compositeMutation.isPending ? (
              <LoadingLogo size="inline" />
            ) : compositeMutation.isError ? (
              <SaveError error={compositeMutation.error} />
            ) : compositeSchedule != null ? (
              (() => {
                // The composite schedule's anchor is `schedule.scheduleStart`. If it
                // is missing, do NOT fabricate one from `Date.now()`: render
                // offsets directly so the display stays truthful.
                const anchorIso = compositeScheduleAnchor(compositeSchedule);
                const rateUnit = compositeSchedule.schedule?.chargingRateUnit ?? 'W';
                const status = compositeSchedule.status;
                return (
                  <div className="space-y-3">
                    {status != null && status !== 'Accepted' && (
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium">{t('common.status')}:</span>
                        <Badge variant="destructive">{stateText(t, status)}</Badge>
                      </div>
                    )}
                    {anchorIso == null && (
                      <p className="text-xs text-muted-foreground">
                        {t('stations.noScheduleAnchor')}
                      </p>
                    )}
                    {periods.length > 0 ? (
                      <>
                        <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>{t('stations.compositeTime')}</TableHead>
                                <TableHead>
                                  {t('smartCharging.powerLimit')} ({rateUnit})
                                </TableHead>
                                <TableHead>{t('smartCharging.phases')}</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {periods.map((period, idx) => {
                                let label: string;
                                if (anchorIso != null) {
                                  const ms =
                                    new Date(anchorIso).getTime() + period.startPeriod * 1000;
                                  const wallClock = new Date(ms).toLocaleString(uiLocale(), {
                                    timeZone: timezone,
                                    hour: 'numeric',
                                    minute: '2-digit',
                                    month: 'short',
                                    day: 'numeric',
                                  });
                                  label = `${wallClock}  (+${String(period.startPeriod)}s)`;
                                } else {
                                  label = `+${String(period.startPeriod)}s`;
                                }
                                return (
                                  <TableRow key={idx}>
                                    <TableCell className="text-xs">{label}</TableCell>
                                    <TableCell className="text-xs">
                                      {String(period.limit)}
                                    </TableCell>
                                    <TableCell className="text-xs">
                                      {period.numberPhases != null
                                        ? String(period.numberPhases)
                                        : t('common.na')}
                                    </TableCell>
                                  </TableRow>
                                );
                              })}
                            </TableBody>
                          </Table>
                        </div>
                        <details className="rounded-md border bg-muted/30">
                          <summary className="cursor-pointer px-3 py-2 text-xs font-medium select-none">
                            {t('stations.viewRaw')}
                          </summary>
                          <pre className="overflow-x-auto p-3 text-xs font-mono max-h-[40vh]">
                            {JSON.stringify(compositeSchedule, null, 2)}
                          </pre>
                        </details>
                      </>
                    ) : (
                      <EmptyState>{t('stations.noChargingProfiles')}</EmptyState>
                    )}
                  </div>
                );
              })()
            ) : null}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  setCompositeDialogOpen(false);
                }}
              >
                {t('common.close')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
