// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { useListSort } from '@/hooks/use-list-sort';
import { stateTexts } from '@/lib/sort-texts';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { SaveButton } from '@/components/save-button';
import { CancelButton } from '@/components/cancel-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { DuplicateButton } from '@/components/duplicate-button';
import { PushButton } from '@/components/push-button';
import { CopyButton } from '@/components/ui/copy-button';
import { DetailPage } from '@/components/ui/detail-page';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { endNotAfterStart } from '@/lib/date-time-range';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Pagination } from '@/components/ui/pagination';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { MatchingStationsCard } from '@/components/MatchingStationsCard';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { CopyableId } from '@/components/copyable-id';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  stopsCharging,
  TimeSlotEditor,
  timeSlotsError,
  type SchedulePeriod,
} from '@/components/smart-charging/TimeSlotEditor';
import { LoadManagedStationsNote } from '@/components/smart-charging/LoadManagedStationsNote';
import { StopChargingConfirm } from '@/components/smart-charging/StopChargingConfirm';
import { templateNumberErrors } from '@/components/smart-charging/template-number-errors';
import { usePushNotSentToast } from '@/hooks/use-push-not-sent-toast';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime } from '@/lib/timezone';
import { TEMPLATE_NAME_MAX_LENGTH, TEMPLATE_PROFILE_ID_MAX } from '@evtivity/lib/template-limits';
import { toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { uiLocale } from '@/lib/formatting';
import { useSavedToast } from '@/components/saved-message';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { HelpTip } from '@/components/ui/help-tip';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { OCPP_VERSION_OPTIONS } from '@/lib/ocpp-version-options';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SectionHeading } from '@/components/ui/section-heading';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';

/** The sort keys of `GET /v1/smart-charging/templates/:id/pushes` (the API list sort definition in `lib/sorts/`). */
const SMART_CHARGING_PUSH_SORT_KEYS = ['createdAt', 'operation', 'status'] as const;

type OcppVersion = '2.1' | '1.6';

const PURPOSES_21 = [
  'ChargingStationMaxProfile',
  'TxDefaultProfile',
  'PriorityCharging',
  'LocalGeneration',
];

// Templates store the 2.1 purpose names; the OCPP server sends
// ChargingStationMaxProfile to a 1.6 station as ChargePointMaxProfile.
const PURPOSES_16 = ['ChargingStationMaxProfile', 'TxDefaultProfile'];

interface TemplateDetail {
  id: string;
  name: string;
  description: string | null;
  ocppVersion: string;
  profilePurpose: string;
  profileKind: string;
  recurrencyKind: string | null;
  profileId: number;
  stackLevel: number;
  evseId: number;
  chargingRateUnit: string;
  schedulePeriods: SchedulePeriod[];
  startSchedule: string | null;
  duration: number | null;
  validFrom: string | null;
  validTo: string | null;
  targetFilter: Record<string, string> | null;
  createdAt: string;
  updatedAt: string;
}

interface FilterOptions {
  sites: { id: string; name: string }[];
  vendors: { id: string; name: string }[];
  models: string[];
}

interface PushRecord {
  id: string;
  operation: 'set' | 'clear';
  status: string;
  stationCount: number;
  acceptedCount: number;
  rejectedCount: number;
  failedCount: number;
  pendingCount: number;
  createdAt: string;
}

const PUSH_STATUS_VARIANT: Record<string, 'default' | 'secondary' | 'success' | 'outline'> = {
  active: 'default',
  completed: 'secondary',
};

function secondsToTimeString(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function formatPeriodStart(
  startSchedule: string | null,
  startPeriodSec: number,
  timezone: string,
): string {
  if (startSchedule == null) return secondsToTimeString(startPeriodSec);
  const ms = new Date(startSchedule).getTime() + startPeriodSec * 1000;
  return new Date(ms).toLocaleString(uiLocale(), {
    timeZone: timezone,
    hour: 'numeric',
    minute: '2-digit',
  });
}

// Mirror of payload built in packages/api/src/lib/charging-profile-push.ts so the
// detail page can preview the exact OCPP 2.1 SetChargingProfile body.
function buildSetChargingProfilePayload(template: TemplateDetail): Record<string, unknown> {
  return {
    evseId: template.evseId,
    chargingProfile: {
      id: template.profileId,
      stackLevel: template.stackLevel,
      chargingProfilePurpose: template.profilePurpose,
      chargingProfileKind: template.profileKind,
      ...(template.recurrencyKind != null ? { recurrencyKind: template.recurrencyKind } : {}),
      ...(template.validFrom != null ? { validFrom: template.validFrom } : {}),
      ...(template.validTo != null ? { validTo: template.validTo } : {}),
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: template.chargingRateUnit,
          ...(template.startSchedule != null ? { startSchedule: template.startSchedule } : {}),
          ...(template.duration != null ? { duration: template.duration } : {}),
          chargingSchedulePeriod: template.schedulePeriods,
        },
      ],
    },
  };
}

function templateForm(template: TemplateDetail | undefined, timezone: string) {
  return {
    editName: template?.name ?? '',
    editDescription: template?.description ?? '',
    editOcppVersion: (template?.ocppVersion ?? '2.1') as OcppVersion,
    editPurpose: template?.profilePurpose ?? '',
    editKind: template?.profileKind ?? '',
    editRecurrency: template?.recurrencyKind ?? 'Daily',
    editProfileId: template != null ? String(template.profileId) : '',
    editStackLevel: template?.stackLevel ?? 0,
    editEvseId: template?.evseId ?? 0,
    editRateUnit: (template?.chargingRateUnit ?? 'W') as 'W' | 'A',
    editPeriods: template?.schedulePeriods ?? [],
    editStartSchedule: toZonedInput(template?.startSchedule, timezone),
    editDuration: template?.duration != null ? String(template.duration) : '',
    editValidFrom: toZonedInput(template?.validFrom, timezone),
    editValidTo: toZonedInput(template?.validTo, timezone),
    editFilterSiteId: template?.targetFilter?.siteId ?? '',
    editFilterVendorId: template?.targetFilter?.vendorId ?? '',
    editFilterModel: template?.targetFilter?.model ?? '',
  };
}

export function SmartChargingTemplateDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const notSentToast = usePushNotSentToast();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const timezone = useUserTimezone();
  const { id } = useParams<{ id: string }>();
  const canReadAudit = useHasPermission('audit:read');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [editing, setEditing] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const {
    page: pushesPage,
    setPage: setPushesPage,
    pageSize: pushesLimit,
    pageCount: pushesPageCount,
  } = useListPage();
  const listSort = useListSort(SMART_CHARGING_PUSH_SORT_KEYS, {
    operation: { set: t('smartCharging.opSet'), clear: t('smartCharging.opClear') },
    status: stateTexts(t, ['active', 'completed']),
  });
  // A new sort starts again at page 1.
  const pushesSort = {
    ...listSort,
    toggle: (key: (typeof SMART_CHARGING_PUSH_SORT_KEYS)[number]) => {
      setPushesPage(1);
      listSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(listSort.params).toString();

  const {
    data: template,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['smart-charging-templates', id],
    queryFn: () => api.get<TemplateDetail>(`/v1/smart-charging/templates/${id ?? ''}`),
    enabled: id != null,
  });

  const [form, setForm, , base] = useLoadedValues(templateForm(template, timezone), undefined, {
    recordId: editing ? (id ?? '') : 'closed',
  });
  const {
    editName,
    editDescription,
    editOcppVersion,
    editPurpose,
    editKind,
    editRecurrency,
    editProfileId,
    editStackLevel,
    editEvseId,
    editRateUnit,
    editPeriods,
    editStartSchedule,
    editDuration,
    editValidFrom,
    editValidTo,
    editFilterSiteId,
    editFilterVendorId,
    editFilterModel,
  } = form;
  const setField = fieldSetter(setForm);
  const setEditName = setField('editName');
  const setEditDescription = setField('editDescription');
  const setEditOcppVersion = setField('editOcppVersion');
  const setEditPurpose = setField('editPurpose');
  const setEditKind = setField('editKind');
  const setEditRecurrency = setField('editRecurrency');
  const setEditProfileId = setField('editProfileId');
  const setEditStackLevel = setField('editStackLevel');
  const setEditEvseId = setField('editEvseId');
  const setEditRateUnit = setField('editRateUnit');
  const setEditPeriods = setField('editPeriods');
  const setEditStartSchedule = setField('editStartSchedule');
  const setEditDuration = setField('editDuration');
  const setEditValidFrom = setField('editValidFrom');
  const setEditValidTo = setField('editValidTo');
  const setEditFilterSiteId = setField('editFilterSiteId');
  const setEditFilterVendorId = setField('editFilterVendorId');
  const setEditFilterModel = setField('editFilterModel');

  const { data: filterOptions } = useQuery({
    queryKey: ['smart-charging-filter-options'],
    queryFn: () => api.get<FilterOptions>('/v1/smart-charging/filter-options'),
  });

  const {
    data: pushes,
    isLoading: pushesLoading,
    isLoadingError: pushesFailed,
    refetch: refetchPushes,
  } = useQuery({
    queryKey: ['smart-charging-templates', id, 'pushes', pushesPage, pushesLimit, listSort.params],
    queryFn: () =>
      api.get<{ data: PushRecord[]; total: number }>(
        `/v1/smart-charging/templates/${id ?? ''}/pushes?page=${String(pushesPage)}&limit=${String(pushesLimit)}${sortQuery ? `&${sortQuery}` : ''}`,
      ),
    enabled: id != null,
    // Poll only while an operation on this page is still running.
    refetchInterval: (query) =>
      query.state.data?.data.some((p) => p.status === 'active') === true ? 5000 : false,
  });

  const updateMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.patch(`/v1/smart-charging/templates/${id ?? ''}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['smart-charging-templates'] });
      void queryClient.invalidateQueries({
        queryKey: ['smart-charging-templates', id, 'matching-stations'],
      });
      setEditing(false);
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.delete(`/v1/smart-charging/templates/${id ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['smart-charging-templates'] });
      void navigate('/smart-charging');
    },
  });

  const duplicateMutation = useCreateMutation({
    meta: { errorToast: true },
    mutationFn: () =>
      api.post<TemplateDetail>(`/v1/smart-charging/templates/${id ?? ''}/duplicate`, {}),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ['smart-charging-templates'] });
      void navigate(`/smart-charging/${data.id}`);
    },
  });

  function showPushed(pushId: string): void {
    void queryClient.invalidateQueries({
      queryKey: ['smart-charging-templates', id, 'pushes'],
    });
    if (pushId === '') notSentToast();
    else void navigate(`/smart-charging/pushes/${pushId}`);
  }

  const pushMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () =>
      api.post<{ success: boolean; pushId: string }>(
        `/v1/smart-charging/templates/${id ?? ''}/push`,
        {},
      ),
    onSuccess: (data) => {
      setPushOpen(false);
      showPushed(data.pushId);
    },
  });

  const clearMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () =>
      api.post<{ success: boolean; pushId: string }>(
        `/v1/smart-charging/templates/${id ?? ''}/clear`,
        {},
      ),
    onSuccess: (data) => {
      setClearOpen(false);
      showPushed(data.pushId);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!editName.trim()) errors.editName = t('validation.required');
    else if (editName.length > TEMPLATE_NAME_MAX_LENGTH) {
      errors.editName = t('validation.maxLength', { max: TEMPLATE_NAME_MAX_LENGTH });
    }
    // A template without a site targets every site.
    if (!hasAllSiteAccess && editFilterSiteId === '') {
      errors.editFilterSiteId = t('validation.selectRequired');
    }
    // Absolute and Recurring profiles both need a start (OCPP 2.1 K01.FR.40).
    if (!editStartSchedule) errors.editStartSchedule = t('validation.required');
    if (endNotAfterStart(editValidFrom, editValidTo, timezone)) {
      errors.editValidTo = t('validation.endAfterStart');
    }
    const slotError = timeSlotsError(editPeriods, editOcppVersion, t);
    if (slotError != null) errors.editPeriods = slotError;
    return {
      ...errors,
      ...templateNumberErrors(
        {
          profileId: editProfileId,
          stackLevel: editStackLevel,
          evseId: editEvseId,
          duration: editDuration,
        },
        t,
      ),
    };
  }

  const validationErrors = getValidationErrors();

  function templateBody(values: typeof form) {
    const orNull = (value: string): string | null => (value !== '' ? value : null);
    const isoOrNull = (value: string, stored: string | null | undefined): string | null =>
      value !== '' ? zonedInputToIso(value, timezone, stored) : null;
    const filter = {
      ...(values.editFilterSiteId !== '' ? { siteId: values.editFilterSiteId } : {}),
      ...(values.editFilterVendorId !== '' ? { vendorId: values.editFilterVendorId } : {}),
      ...(values.editFilterModel !== '' ? { model: values.editFilterModel } : {}),
    };
    return {
      name: values.editName,
      description: orNull(values.editDescription),
      ocppVersion: values.editOcppVersion,
      profilePurpose: values.editPurpose,
      profileKind: values.editKind,
      recurrencyKind: values.editKind === 'Recurring' ? values.editRecurrency : null,
      profileId: Number(values.editProfileId),
      stackLevel: values.editStackLevel,
      evseId: values.editEvseId,
      chargingRateUnit: values.editRateUnit,
      schedulePeriods: values.editPeriods,
      startSchedule: isoOrNull(values.editStartSchedule, template?.startSchedule),
      duration: values.editDuration !== '' ? parseInt(values.editDuration, 10) : null,
      validFrom: isoOrNull(values.editValidFrom, template?.validFrom),
      validTo: isoOrNull(values.editValidTo, template?.validTo),
      targetFilter: Object.keys(filter).length > 0 ? filter : null,
    };
  }

  function save(): void {
    updateMutation.mutate(changedFields(templateBody(form), templateBody(base)));
  }

  function startEdit(): void {
    if (template == null) return;
    setHasSubmitted(false);
    setEditing(true);
  }

  function resolveSiteName(siteId: string): string {
    return filterOptions?.sites.find((s) => s.id === siteId)?.name ?? siteId;
  }

  function resolveVendorName(vendorId: string): string {
    return filterOptions?.vendors.find((v) => v.id === vendorId)?.name ?? vendorId;
  }

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (template == null) {
    return (
      <DetailLoadError
        backTo="/smart-charging"
        title={t('smartCharging.title')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  const hasFilter =
    template.targetFilter != null &&
    (template.targetFilter.siteId != null ||
      template.targetFilter.vendorId != null ||
      template.targetFilter.model != null);

  // A template without a site targets every site: only all-site users manage
  // it (the API answers others 404).
  const canManageTemplate = hasAllSiteAccess || template.targetFilter?.siteId != null;

  const editPurposes = editOcppVersion === '1.6' ? PURPOSES_16 : PURPOSES_21;

  return (
    <DetailPage
      backTo="/smart-charging"
      title={template.name}
      subtitle={<CopyableId id={template.id} />}
      nav={
        <EntityNavButtons
          resource="smart-charging/templates"
          basePath="/smart-charging"
          currentId={id}
        />
      }
    >
      <Card>
        <CardHeader
          variant="actions"
          title={t('common.details')}
          actionsClassName="*:grow sm:*:grow-0"
          actions={
            canManageTemplate && (
              <>
                {!editing && (
                  <EditButton
                    access="smartCharging:write"
                    label={t('common.edit')}
                    onClick={startEdit}
                  />
                )}
                {!editing && (
                  <DuplicateButton
                    access="smartCharging:write"
                    label={t('common.duplicate')}
                    disabled={duplicateMutation.isPending}
                    onClick={() => {
                      setDuplicateOpen(true);
                    }}
                  />
                )}
                <PushButton
                  access="smartCharging:write"
                  label={t('smartCharging.push')}
                  onClick={() => {
                    setPushOpen(true);
                  }}
                />
                <RemoveButton
                  access="smartCharging:write"
                  label={t('smartCharging.clearFromStations')}
                  onClick={() => {
                    setClearOpen(true);
                  }}
                />
                <RemoveButton
                  access="smartCharging:write"
                  label={t('common.delete')}
                  onClick={() => {
                    setDeleteOpen(true);
                  }}
                />
              </>
            )
          }
        />
        <CardContent>
          {editing ? (
            <form
              className="grid gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                setHasSubmitted(true);
                if (Object.keys(validationErrors).length > 0) return;
                if (stopsCharging(editPeriods)) setConfirmStop(true);
                else save();
              }}
            >
              <FormField
                id="scd-edit-name"
                label={t('common.name')}
                error={hasSubmitted && validationErrors.editName}
              >
                <Input
                  id="scd-edit-name"
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value);
                  }}
                />
              </FormField>
              <FormField id="scd-edit-description" label={t('common.description')}>
                <Input
                  id="scd-edit-description"
                  value={editDescription}
                  onChange={(e) => {
                    setEditDescription(e.target.value);
                  }}
                />
              </FormField>

              <FormField
                id="field-smart-charging-ocpp-version"
                label={t('smartCharging.ocppVersion')}
                as="group"
              >
                <SegmentedControl
                  aria-label={t('smartCharging.ocppVersion')}
                  value={editOcppVersion}
                  onValueChange={(version) => {
                    setEditOcppVersion(version);
                    const purposes = version === '1.6' ? PURPOSES_16 : PURPOSES_21;
                    if (!purposes.includes(editPurpose)) {
                      setEditPurpose(purposes[0] ?? '');
                    }
                  }}
                  options={OCPP_VERSION_OPTIONS}
                />
              </FormField>

              <div
                className={`grid grid-cols-1 items-start gap-4 ${editKind === 'Recurring' ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}
              >
                <div className="grid gap-2">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="edit-purpose-select">{t('smartCharging.profilePurpose')}</Label>
                    <HelpTip content={t('smartCharging.tooltips.profilePurpose')} />
                  </div>
                  <Select
                    id="edit-purpose-select"
                    value={editPurpose}
                    onChange={(e) => {
                      setEditPurpose(e.target.value);
                    }}
                  >
                    {editPurposes.map((p) => (
                      <option key={p} value={p}>
                        {t(`smartCharging.purposes.${p}`, { defaultValue: p })}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="grid gap-2">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="edit-kind-select">{t('smartCharging.profileKind')}</Label>
                    <HelpTip content={t('smartCharging.tooltips.profileKind')} />
                  </div>
                  <Select
                    id="edit-kind-select"
                    value={editKind}
                    onChange={(e) => {
                      setEditKind(e.target.value);
                    }}
                  >
                    <option value="Absolute">{t('smartCharging.kinds.Absolute')}</option>
                    <option value="Recurring">{t('smartCharging.kinds.Recurring')}</option>
                  </Select>
                </div>
                {editKind === 'Recurring' && (
                  <div className="grid gap-2">
                    <div className="flex items-center gap-1.5">
                      <Label htmlFor="edit-recurrency-select">
                        {t('smartCharging.recurrencyKind')}
                      </Label>
                      <HelpTip content={t('smartCharging.tooltips.recurrencyKind')} />
                    </div>
                    <Select
                      id="edit-recurrency-select"
                      value={editRecurrency}
                      onChange={(e) => {
                        setEditRecurrency(e.target.value);
                      }}
                    >
                      <option value="Daily">{t('smartCharging.recurrence.Daily')}</option>
                      <option value="Weekly">{t('smartCharging.recurrence.Weekly')}</option>
                    </Select>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-start">
                <FormField
                  id="scd-edit-profile-id"
                  label={t('smartCharging.profileId')}
                  tip={t('smartCharging.tooltips.profileId')}
                  error={hasSubmitted && validationErrors.profileId}
                >
                  <Input
                    id="scd-edit-profile-id"
                    type="number"
                    min={1}
                    max={TEMPLATE_PROFILE_ID_MAX}
                    value={editProfileId}
                    onChange={(e) => {
                      setEditProfileId(e.target.value);
                    }}
                  />
                </FormField>
                <FormField
                  id="scd-edit-stack-level"
                  label={t('smartCharging.stackLevel')}
                  tip={t('smartCharging.tooltips.stackLevel')}
                  error={hasSubmitted && validationErrors.stackLevel}
                >
                  <Input
                    id="scd-edit-stack-level"
                    type="number"
                    min={0}
                    value={editStackLevel}
                    onChange={(e) => {
                      setEditStackLevel(e.target.value === '' ? 0 : parseInt(e.target.value, 10));
                    }}
                  />
                </FormField>
                <FormField
                  id="scd-edit-evse-id"
                  label={t('smartCharging.evseId')}
                  tip={t('smartCharging.tooltips.evseId')}
                  error={hasSubmitted && validationErrors.evseId}
                >
                  <Input
                    id="scd-edit-evse-id"
                    type="number"
                    min={0}
                    value={editEvseId}
                    onChange={(e) => {
                      setEditEvseId(e.target.value === '' ? 0 : parseInt(e.target.value, 10));
                    }}
                  />
                </FormField>
                <FormField id="edit-rate-unit-select" label={t('smartCharging.chargingRateUnit')}>
                  <Select
                    id="edit-rate-unit-select"
                    value={editRateUnit}
                    onChange={(e) => {
                      setEditRateUnit(e.target.value as 'W' | 'A');
                    }}
                  >
                    <option value="W">W (Watts)</option>
                    <option value="A">A (Amperes)</option>
                  </Select>
                </FormField>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-start">
                <FormField
                  id="scd-edit-start-schedule"
                  label={t('smartCharging.startSchedule')}
                  error={hasSubmitted && validationErrors.editStartSchedule}
                >
                  <DateTimeInput
                    id="scd-edit-start-schedule"
                    value={editStartSchedule}
                    onChange={(value) => {
                      setEditStartSchedule(value);
                    }}
                    invalid={hasSubmitted && validationErrors.editStartSchedule != null}
                  />
                </FormField>
                <DateTimeRangeControl
                  id="scd-edit-valid"
                  layout="fields"
                  from={editValidFrom}
                  to={editValidTo}
                  onFromChange={setEditValidFrom}
                  onToChange={setEditValidTo}
                  labels={{ from: t('smartCharging.validFrom'), to: t('smartCharging.validTo') }}
                />
                <FormField
                  id="scd-edit-duration"
                  label={t('smartCharging.durationSeconds')}
                  error={hasSubmitted && validationErrors.duration}
                >
                  <Input
                    id="scd-edit-duration"
                    type="number"
                    min={1}
                    value={editDuration}
                    placeholder="86400"
                    onChange={(e) => {
                      setEditDuration(e.target.value);
                    }}
                  />
                </FormField>
              </div>

              <TimeSlotEditor
                periods={editPeriods}
                onChange={setEditPeriods}
                showErrors={hasSubmitted}
                rateUnit={editRateUnit}
                ocppVersion={editOcppVersion}
                startSchedule={
                  editStartSchedule
                    ? zonedInputToIso(editStartSchedule, timezone, template.startSchedule)
                    : null
                }
                timezone={timezone}
              />

              <SectionHeading
                className="pt-2"
                title={t('smartCharging.targetFilter')}
                description={t('configTemplates.targetFilterHelp')}
              />
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                <FormField
                  id="edit-filter-site-select"
                  label={t('configTemplates.site')}
                  error={hasSubmitted && validationErrors.editFilterSiteId}
                >
                  <Select
                    id="edit-filter-site-select"
                    value={editFilterSiteId}
                    onChange={(e) => {
                      setEditFilterSiteId(e.target.value);
                    }}
                  >
                    <option value="">
                      {hasAllSiteAccess ? t('configTemplates.allSites') : t('common.select')}
                    </option>
                    {filterOptions?.sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField id="edit-filter-vendor-select" label={t('configTemplates.vendor')}>
                  <Select
                    id="edit-filter-vendor-select"
                    value={editFilterVendorId}
                    onChange={(e) => {
                      setEditFilterVendorId(e.target.value);
                    }}
                  >
                    <option value="">{t('configTemplates.allVendors')}</option>
                    {filterOptions?.vendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField id="edit-filter-model-select" label={t('configTemplates.model')}>
                  <Select
                    id="edit-filter-model-select"
                    value={editFilterModel}
                    onChange={(e) => {
                      setEditFilterModel(e.target.value);
                    }}
                  >
                    <option value="">{t('configTemplates.allModels')}</option>
                    {filterOptions?.models.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </div>

              <div className="flex justify-end items-center gap-3">
                <CancelButton
                  onClick={() => {
                    setEditing(false);
                    setHasSubmitted(false);
                  }}
                />
                <SaveButton access="smartCharging:write" isPending={updateMutation.isPending} />
                {updateMutation.isError && (
                  <SaveError>
                    {getApiErrorCode(updateMutation.error) === 'PROFILE_ID_IN_USE'
                      ? t('smartCharging.errors.profileIdInUse')
                      : getErrorMessage(updateMutation.error, t)}
                  </SaveError>
                )}
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <DescriptionList layout="grid">
                <DescriptionItem label={t('common.description')}>
                  {template.description ?? '-'}
                </DescriptionItem>
                <DescriptionItem label={t('smartCharging.ocppVersion')}>
                  OCPP {template.ocppVersion}
                </DescriptionItem>
                <DescriptionItem label={t('smartCharging.profilePurpose')}>
                  {t(`smartCharging.purposes.${template.profilePurpose}`, {
                    defaultValue: template.profilePurpose,
                  })}
                </DescriptionItem>
                <DescriptionItem label={t('smartCharging.profileKind')}>
                  {t(`smartCharging.kinds.${template.profileKind}`, {
                    defaultValue: template.profileKind,
                  })}
                  {template.recurrencyKind != null && (
                    <span className="text-muted-foreground">
                      {' '}
                      (
                      {t(`smartCharging.recurrence.${template.recurrencyKind}`, {
                        defaultValue: template.recurrencyKind,
                      })}
                      )
                    </span>
                  )}
                </DescriptionItem>
                <DescriptionItem label={t('smartCharging.profileId')}>
                  {template.profileId}
                </DescriptionItem>
                <DescriptionItem label={t('smartCharging.stackLevel')}>
                  {template.stackLevel}
                </DescriptionItem>
                <DescriptionItem label={t('smartCharging.evseId')}>
                  {template.evseId}
                </DescriptionItem>
                <DescriptionItem label={t('smartCharging.chargingRateUnit')}>
                  {template.chargingRateUnit}
                </DescriptionItem>
                {template.startSchedule != null && (
                  <DescriptionItem label={t('smartCharging.startSchedule')}>
                    {formatDateTime(template.startSchedule, timezone)}
                  </DescriptionItem>
                )}
                {template.duration != null && (
                  <DescriptionItem label={t('smartCharging.duration')}>
                    {template.duration}s
                  </DescriptionItem>
                )}
                {template.validFrom != null && (
                  <DescriptionItem label={t('smartCharging.validFrom')}>
                    {formatDateTime(template.validFrom, timezone)}
                  </DescriptionItem>
                )}
                {template.validTo != null && (
                  <DescriptionItem label={t('smartCharging.validTo')}>
                    {formatDateTime(template.validTo, timezone)}
                  </DescriptionItem>
                )}
                <DescriptionItem label={t('common.created')}>
                  {formatDateTime(template.createdAt, timezone)}
                </DescriptionItem>
                {hasFilter && (
                  <>
                    {template.targetFilter?.siteId != null && (
                      <DescriptionItem label={t('configTemplates.site')}>
                        {resolveSiteName(template.targetFilter.siteId)}
                      </DescriptionItem>
                    )}
                    {template.targetFilter?.vendorId != null && (
                      <DescriptionItem label={t('configTemplates.vendor')}>
                        {resolveVendorName(template.targetFilter.vendorId)}
                      </DescriptionItem>
                    )}
                    {template.targetFilter?.model != null && (
                      <DescriptionItem label={t('configTemplates.model')}>
                        {template.targetFilter.model}
                      </DescriptionItem>
                    )}
                  </>
                )}
              </DescriptionList>

              <div>
                <SectionHeading
                  className="mb-2"
                  title={
                    <>
                      {t('smartCharging.schedulePeriods')} ({template.schedulePeriods.length})
                    </>
                  }
                />
                {template.schedulePeriods.length === 0 ? (
                  <EmptyState>{t('smartCharging.noTimeSlots')}</EmptyState>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('smartCharging.startTime')}</TableHead>
                          <TableHead>
                            {t('smartCharging.powerLimit')} ({template.chargingRateUnit})
                          </TableHead>
                          <TableHead>{t('smartCharging.phases')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {template.schedulePeriods.map((period, i) => (
                          <TableRow key={i}>
                            <TableCell className="text-xs">
                              {formatPeriodStart(
                                template.startSchedule,
                                period.startPeriod,
                                timezone,
                              )}
                            </TableCell>
                            <TableCell className="text-xs">{period.limit}</TableCell>
                            <TableCell className="text-xs">{period.numberPhases ?? '-'}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {!editing && (
        <Card>
          <CardHeader
            variant="actions"
            title={t('smartCharging.rawProfile')}
            actions={
              <CopyButton
                value={JSON.stringify(buildSetChargingProfilePayload(template), null, 2)}
                text={t('common.copy')}
              />
            }
          />
          <CardContent>
            <pre className="overflow-x-auto rounded-md bg-muted p-4 text-xs font-mono">
              {JSON.stringify(buildSetChargingProfilePayload(template), null, 2)}
            </pre>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('smartCharging.pushes')}</CardTitle>
        </CardHeader>
        <CardContent>
          {pushesLoading ? (
            <LoadingState />
          ) : pushesFailed ? (
            <ErrorState
              onRetry={() => {
                void refetchPushes();
              }}
            />
          ) : (pushes?.total ?? 0) === 0 ? (
            <EmptyState>{t('smartCharging.noPushes')}</EmptyState>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <SortableTableHead sortKey="createdAt" sort={pushesSort}>
                        {t('common.timestamp')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="operation" sort={pushesSort}>
                        {t('smartCharging.operation')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="status" sort={pushesSort}>
                        {t('common.status')}
                      </SortableTableHead>
                      <TableHead>{t('nav.stations')}</TableHead>
                      <TableHead>{t('smartCharging.accepted')}</TableHead>
                      <TableHead>{t('smartCharging.rejected')}</TableHead>
                      <TableHead>{t('smartCharging.failed')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pushes?.data.map((push) => (
                      <TableRow
                        key={push.id}
                        className="cursor-pointer"
                        data-testid={`smart-charging-push-row-${push.id}`}
                        onClick={() => {
                          void navigate(`/smart-charging/pushes/${push.id}`);
                        }}
                      >
                        <TableCell className="text-xs" data-testid="row-click-target">
                          {formatDateTime(push.createdAt, timezone)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={push.operation === 'clear' ? 'destructive' : 'default'}>
                            {push.operation === 'clear'
                              ? t('smartCharging.opClear')
                              : t('smartCharging.opSet')}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={PUSH_STATUS_VARIANT[push.status] ?? 'outline'}>
                            {stateText(t, push.status)}
                          </Badge>
                        </TableCell>
                        <TableCell>{push.stationCount}</TableCell>
                        <TableCell>{push.acceptedCount}</TableCell>
                        <TableCell>
                          {push.rejectedCount > 0 ? (
                            <span className="text-warning-text">{push.rejectedCount}</span>
                          ) : (
                            0
                          )}
                        </TableCell>
                        <TableCell>
                          {push.failedCount > 0 ? (
                            <span className="text-destructive">{push.failedCount}</span>
                          ) : (
                            0
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <Pagination
                page={pushesPage}
                totalPages={pushesPageCount(pushes?.total ?? 0)}
                onPageChange={setPushesPage}
              />
            </>
          )}
        </CardContent>
      </Card>

      <div className="space-y-2">
        <h2 className="text-lg font-semibold">{t('firmwareCampaigns.matchingStations')}</h2>
        <MatchingStationsCard
          endpoint={`/v1/smart-charging/templates/${id ?? ''}/matching-stations`}
          queryKey={['smart-charging-templates', id ?? '', 'matching-stations']}
        />
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('smartCharging.confirmDelete')}
        description={t('smartCharging.confirmDeleteDescription')}
        confirmLabel={t('common.delete')}
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      />

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title={t('smartCharging.confirmClearFromStations')}
        description={t('smartCharging.confirmClearFromStationsDescription')}
        confirmLabel={t('smartCharging.clearFromStations')}
        variant="destructive"
        isPending={clearMutation.isPending}
        onConfirm={() => {
          clearMutation.mutate();
        }}
      />

      <ConfirmDialog
        open={pushOpen}
        onOpenChange={setPushOpen}
        title={t('smartCharging.confirmPush')}
        description={t('smartCharging.confirmPushDescription')}
        confirmLabel={t('smartCharging.push')}
        isPending={pushMutation.isPending}
        onConfirm={() => {
          pushMutation.mutate();
        }}
      >
        <LoadManagedStationsNote templateId={id ?? ''} />
        {stopsCharging(template.schedulePeriods) && (
          <Alert variant="warning">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <AlertDescription>{t('smartCharging.stopChargingDescription')}</AlertDescription>
          </Alert>
        )}
      </ConfirmDialog>
      <StopChargingConfirm open={confirmStop} onOpenChange={setConfirmStop} onConfirm={save} />
      <ConfirmDialog
        open={duplicateOpen}
        onOpenChange={setDuplicateOpen}
        title={t('common.confirmDuplicate')}
        description={t('common.confirmDuplicateDescription')}
        confirmLabel={t('common.duplicate')}
        isPending={duplicateMutation.isPending}
        onConfirm={() => {
          duplicateMutation.mutate();
        }}
      />

      {canReadAudit && (
        <div className="space-y-2">
          <h2 className="text-xl font-semibold">{t('audit.history')}</h2>
          <EntityHistoryTab entityType="smart_charging_template" entityId={id ?? ''} />
        </div>
      )}
    </DetailPage>
  );
}
