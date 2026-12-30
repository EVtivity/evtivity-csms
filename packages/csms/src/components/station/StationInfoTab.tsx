// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { positionErrors } from '@/lib/position-errors';
import { ocppVersionLabel } from '@/lib/ocpp-version';
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ParseKeys } from 'i18next';
import { EditButton } from '@/components/edit-button';
import { StationFaultList } from '@/components/station/StationFaultList';
import { BlockButton } from '@/components/block-button';
import { RemoveButton } from '@/components/remove-button';
import { CopyableId } from '@/components/copyable-id';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SiteCombobox } from '@/components/site-combobox';
import { GoogleMapPicker } from '@/components/GoogleMapPicker';
import { FileViewerDialog } from '@/components/FileViewerDialog';
import { isValidIccid } from '@evtivity/lib/iccid';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api, getApiErrorCode } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { useToast } from '@/components/ui/toast';
import { OCPP_BASE_URL } from '@/lib/config';
import { formatDateTime } from '@/lib/timezone';
import { StationAiInsightsRow } from './StationAiInsightsRow';
import { StationUsesUnitsField } from './StationUsesUnitsField';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import type { StationAiInsightsState } from './StationAiInsightsRow';
import { useSavedToast } from '@/components/saved-message';
import { stationSimKey, useStationSim } from '@/components/sim/sim-connectivity';
import { HelpTip } from '@/components/ui/help-tip';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Station extends StationAiInsightsState {
  id: string;
  stationId: string;
  siteId: string | null;
  siteName: string | null;
  vendorName: string | null;
  model: string | null;
  serialNumber: string | null;
  /** A boot reported the model: read-only. */
  modelReported?: boolean | undefined;
  /** A boot reported a serial number: read-only. */
  serialNumberReported?: boolean | undefined;
  firmwareVersion: string | null;
  /** The Local Controller the station connects through. */
  localControllerId?: string | null;
  unitCount?: number | undefined;
  usesUnits?: boolean | undefined;
  iccid: string | null;
  imsi: string | null;
  availability: string;
  onboardingStatus: string;
  /** It never connected and has no session, invoice or log: it can be deleted. */
  deletable?: boolean;
  status: string;
  statusReason?: string | null | undefined;
  isOnline: boolean;
  isSimulator: boolean;
  lastHeartbeat: string | null;
  ocppProtocol: string | null;
  securityProfile: number;
  hasPassword: boolean;
  latitude: string | null;
  longitude: string | null;
  reservationsEnabled: boolean;
  siteHoursOfOperation: string | null;
  siteFreeVendEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface StationImage {
  id: number;
  stationId: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  s3Key: string;
  s3Bucket: string;
  caption: string | null;
  tags: string[];
  isDriverVisible: boolean;
  isMainImage: boolean;
  sortOrder: number;
  uploadedBy: string | null;
  createdAt: string;
}

export interface StationInfoTabProps {
  station: Station;
  stationId: string;
  siteTimezone: string;
  /** A SIM provider or station signal reads are on: show the ICCID and IMSI. */
  simEnabled?: boolean;
}

const IMSI_PATTERN = /^\d{1,15}$/;

/** The station PATCH `simAttachment` values that attached nothing, and what the user is told. */
/** Refusals shown at the Site field. */
const SITE_ERROR_CODES = new Set(['SITE_NOT_FOUND', 'STATION_SITE_REQUIRED']);

const SIM_NOT_ATTACHED_KEYS: Readonly<Record<string, ParseKeys>> = {
  attached_elsewhere: 'stations.sim.attachmentResult.attachedElsewhere',
  sim_inactive: 'stations.sim.attachmentResult.simInactive',
  attach_conflict: 'stations.sim.attachmentResult.attachConflict',
};

function stationForm(station: Station) {
  return {
    model: station.model ?? '',
    serialNumber: station.serialNumber ?? '',
    siteId: station.siteId ?? '',
    isSimulator: station.isSimulator,
    usesUnits: station.usesUnits ?? false,
    latitude: station.latitude ?? '',
    longitude: station.longitude ?? '',
    iccid: station.iccid ?? '',
    imsi: station.imsi ?? '',
  };
}

export function StationInfoTab({
  station,
  stationId,
  siteTimezone,
  simEnabled = false,
}: StationInfoTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const navigate = useNavigate();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(stationForm(station), undefined, {
    recordId: editing ? station.id : 'closed',
  });
  const { model, serialNumber, siteId, isSimulator, usesUnits, latitude, longitude, iccid, imsi } =
    form;
  const setField = fieldSetter(setForm);
  const setModel = setField('model');
  const setSerialNumber = setField('serialNumber');
  const setSiteId = setField('siteId');
  const setIsSimulator = setField('isSimulator');
  const setUsesUnits = setField('usesUnits');
  const setLatitude = setField('latitude');
  const setLongitude = setField('longitude');
  const setIccid = setField('iccid');
  const setImsi = setField('imsi');
  // Shown while Enable Station Units is on, and on a station that still uses units.
  const { stationUnitsEnabled } = useFeatureFlags().flags;
  const showUsesUnits = stationUnitsEnabled || station.usesUnits === true;
  // The station reports these at its boot, so the form keeps them read-only.
  const reportedNote = station.modelReported === true || station.serialNumberReported === true;
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const canWriteStations = useHasPermission('stations:write');
  const canEditSim = simEnabled && canWriteStations;
  // A confirmed SIM is changed only with the right to SIMs, as on the tab Connectivity.
  const canWriteSims = useHasPermission('sims:write');
  const simToCheck = useStationSim(editing && canEditSim && !canWriteSims ? stationId : '');
  const simConfirmed = !canWriteSims && simToCheck.data?.attachment?.confirmedAt != null;
  const iccidLocked = simConfirmed || simToCheck.isLoading;
  const [mainImageUrl, setMainImageUrl] = useState<string | null>(null);
  const [headerViewerOpen, setHeaderViewerOpen] = useState(false);

  const { data: stationImages } = useQuery({
    queryKey: ['stations', stationId, 'images'],
    queryFn: () => api.get<StationImage[]>(`/v1/stations/${stationId}/images`),
  });

  const mainImage = stationImages?.find((img) => img.isMainImage);

  useEffect(() => {
    if (mainImage == null) {
      setMainImageUrl(null);
      return;
    }
    api
      .get<{ downloadUrl: string }>(
        `/v1/stations/${stationId}/images/${String(mainImage.id)}/download-url`,
      )
      .then((res) => {
        setMainImageUrl(res.downloadUrl);
      })
      .catch(() => {
        setMainImageUrl(null);
      });
  }, [mainImage, stationId]);

  const updateMutation = useMutation({
    mutationFn: (body: {
      model?: string | null;
      serialNumber?: string | null;
      siteId?: string | null;
      isSimulator?: boolean;
      usesUnits?: boolean;
      latitude?: string | null;
      longitude?: string | null;
      iccid?: string | null;
      imsi?: string | null;
    }) => api.patch<Station & { simAttachment?: string }>(`/v1/stations/${stationId}`, body),
    onSuccess: (data, body) => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      // A new ICCID can attach, replace or detach the station's SIM, and create a SIM.
      if ('iccid' in body || 'imsi' in body) {
        void queryClient.invalidateQueries({ queryKey: stationSimKey(stationId) });
        void queryClient.invalidateQueries({ queryKey: ['sims'] });
      }
      // The ICCID is saved, but its SIM could not be attached to this station.
      const notAttached =
        data.simAttachment != null ? SIM_NOT_ATTACHED_KEYS[data.simAttachment] : undefined;
      if (notAttached != null) toast({ variant: 'warning', title: t(notAttached) });
      setEditing(false);
    },
    onError: (err) => {
      // Its SIM was confirmed meanwhile: read it again, so the field shows that.
      if (getApiErrorCode(err) === 'INSUFFICIENT_PERMISSIONS') {
        void queryClient.invalidateQueries({ queryKey: stationSimKey(stationId) });
      }
      // The chosen site is gone. The choice stays with its error, never emptied: saving no site
      // would also take the station off its circuit. The picker reads the site again and holds
      // back the next Save.
      if (getApiErrorCode(err) !== 'SITE_NOT_FOUND') return;
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      void queryClient.invalidateQueries({ queryKey: ['sites-lookup'] });
    },
  });
  const siteError = SITE_ERROR_CODES.has(getApiErrorCode(updateMutation.error) ?? '')
    ? getErrorMessage(updateMutation.error, t)
    : null;

  const [blockConfirmOpen, setBlockConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [adoptConfirmOpen, setAdoptConfirmOpen] = useState(false);

  const blockMutation = useMutation({
    mutationFn: () => api.post(`/v1/stations/${stationId}/block`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      toast({ variant: 'success', title: t('stations.blockedSuccess') });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });
  // Only a station that never connected and has no record can be deleted.
  const deleteMutation = useMutation({
    mutationFn: () => api.delete(`/v1/stations/${stationId}/permanent`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      toast({ variant: 'success', title: t('stations.deletedSuccess') });
      void navigate('/stations');
    },
    // The question stays open and says why the station stays (`refreshAfterRefusal` reads it again).
  });

  // A refused delete counts at once, also before the station was read again.
  const canDelete =
    station.deletable === true && getApiErrorCode(deleteMutation.error) !== 'STATION_HAS_RECORDS';

  function startEdit(): void {
    setHasSubmitted(false);
    setEditing(true);
  }

  const simErrors: { iccid?: string; imsi?: string } = {};
  if (canEditSim && !iccidLocked && iccid.trim() !== '' && !isValidIccid(iccid.trim())) {
    simErrors.iccid = t('stations.sim.iccidInvalid');
  }
  if (canEditSim && imsi.trim() !== '' && !IMSI_PATTERN.test(imsi.trim())) {
    simErrors.imsi = t('stations.sim.imsiInvalid');
  }

  const placeErrors = positionErrors(t, latitude, longitude);

  // An emptied field is cleared.
  const stationBody = (values: typeof form) => ({
    model: values.model.trim() === '' ? null : values.model.trim(),
    serialNumber: values.serialNumber.trim() === '' ? null : values.serialNumber.trim(),
    siteId: values.siteId !== '' ? values.siteId : null,
    isSimulator: values.isSimulator,
    usesUnits: values.usesUnits,
    latitude: values.latitude.trim() === '' ? null : values.latitude.trim(),
    longitude: values.longitude.trim() === '' ? null : values.longitude.trim(),
    iccid: values.iccid.trim() === '' ? null : values.iccid.trim(),
    imsi: values.imsi.trim() === '' ? null : values.imsi.trim(),
  });

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(simErrors).length > 0 || Object.keys(placeErrors).length > 0) return;
    // Marking a real station as a simulator hands its identity to the simulator:
    // the operator confirms it first.
    if (isSimulator && !station.isSimulator) {
      setAdoptConfirmOpen(true);
      return;
    }
    saveStation();
  }

  function saveStation(): void {
    // Only the edited fields, so saving other fields never re-enters the ICCID.
    const {
      model: editedModel,
      serialNumber: editedSerial,
      iccid: editedIccid,
      imsi: editedImsi,
      ...edited
    } = changedFields(stationBody(form), stationBody(base));
    updateMutation.mutate({
      ...edited,
      ...(canEditSim && !iccidLocked && editedIccid !== undefined ? { iccid: editedIccid } : {}),
      ...(canEditSim && editedImsi !== undefined ? { imsi: editedImsi } : {}),
      ...(editedModel !== undefined && station.modelReported !== true
        ? { model: editedModel }
        : {}),
      ...(editedSerial !== undefined && station.serialNumberReported !== true
        ? { serialNumber: editedSerial }
        : {}),
    });
  }

  const hardwareFields = (
    <>
      <DescriptionItem label={t('stations.vendor')}>{station.vendorName ?? '-'}</DescriptionItem>
      <DescriptionItem label={t('stations.model')}>{station.model ?? '-'}</DescriptionItem>
      <DescriptionItem label={t('stations.serialNumber')}>
        {station.serialNumber ?? '-'}
      </DescriptionItem>
      <DescriptionItem label={t('stations.firmware')}>
        {station.firmwareVersion ?? '-'}
      </DescriptionItem>
    </>
  );

  return (
    <>
      <TabPanel
        title={t('common.details')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {!editing && (
              <EditButton access="stations:write" label={t('common.edit')} onClick={startEdit} />
            )}
            {station.onboardingStatus !== 'blocked' && (
              <BlockButton
                access="stations:write"
                label={t('stations.blockStation')}
                onClick={() => {
                  setBlockConfirmOpen(true);
                }}
                disabled={blockMutation.isPending}
              />
            )}
            {station.deletable === true && (
              <RemoveButton
                access="stations:write"
                label={t('common.delete')}
                onClick={() => {
                  setDeleteConfirmOpen(true);
                }}
                disabled={deleteMutation.isPending}
              />
            )}
          </div>
        }
      >
        {editing ? (
          <form noValidate onSubmit={handleSave} className="space-y-4">
            <FormField id="edit-model" label={t('stations.model')}>
              <Input
                id="edit-model"
                // What the station reports wins over a text typed before it did.
                value={station.modelReported === true ? (station.model ?? '') : model}
                disabled={station.modelReported === true}
                aria-describedby={reportedNote ? 'edit-reported-note' : undefined}
                onChange={(e) => {
                  setModel(e.target.value);
                }}
              />
            </FormField>
            <FormField id="edit-serial" label={t('stations.serialNumber')} as="custom">
              <Input
                id="edit-serial"
                value={
                  station.serialNumberReported === true
                    ? (station.serialNumber ?? '')
                    : serialNumber
                }
                disabled={station.serialNumberReported === true}
                aria-describedby={reportedNote ? 'edit-reported-note' : undefined}
                onChange={(e) => {
                  setSerialNumber(e.target.value);
                }}
              />
              {reportedNote && (
                <p id="edit-reported-note" className="text-xs text-muted-foreground">
                  {t(
                    station.serialNumberReported === true
                      ? 'stations.reportedFieldsNote'
                      : 'stations.reportedModelNote',
                  )}
                </p>
              )}
            </FormField>
            <FormField id="edit-site" label={t('stations.site')} error={siteError}>
              <SiteCombobox
                id="edit-site"
                value={siteId}
                valueLabel={
                  siteId !== '' && siteId === station.siteId ? station.siteName : undefined
                }
                placeholder={t('common.noSite')}
                onChange={(id) => {
                  setSiteId(id);
                  if (siteError != null) updateMutation.reset();
                }}
              />
            </FormField>
            <CheckboxField
              id="edit-simulator"
              label={t('stations.isSimulator')}
              checked={isSimulator}
              onChange={(e) => {
                setIsSimulator(e.target.checked);
              }}
            />
            {showUsesUnits && (
              <StationUsesUnitsField
                id="edit-uses-units"
                checked={usesUnits}
                onCheckedChange={setUsesUnits}
              />
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="edit-latitude"
                label={t('stations.latitude')}
                error={hasSubmitted && placeErrors.latitude}
              >
                <DecimalInput
                  id="edit-latitude"
                  grouping={false}
                  value={latitude}
                  onChange={setLatitude}
                  placeholder="43.338131"
                  allowNegative
                />
              </FormField>
              <FormField
                id="edit-longitude"
                label={t('stations.longitude')}
                error={hasSubmitted && placeErrors.longitude}
              >
                <DecimalInput
                  id="edit-longitude"
                  grouping={false}
                  value={longitude}
                  onChange={setLongitude}
                  placeholder="-73.695849"
                  allowNegative
                />
              </FormField>
            </div>
            {canEditSim && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <FormField
                  id="edit-iccid"
                  label={t('stations.iccid')}
                  help={t(
                    simConfirmed ? 'stations.sim.iccidConfirmedHint' : 'stations.sim.iccidHint',
                  )}
                  error={hasSubmitted && simErrors.iccid != null ? simErrors.iccid : undefined}
                >
                  <Input
                    id="edit-iccid"
                    value={iccidLocked ? (station.iccid ?? '') : iccid}
                    disabled={iccidLocked}
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => {
                      setIccid(e.target.value);
                    }}
                  />
                </FormField>
                <FormField
                  id="edit-imsi"
                  label={t('stations.imsi')}
                  help={t('stations.sim.imsiHint')}
                  error={hasSubmitted && simErrors.imsi != null ? simErrors.imsi : undefined}
                >
                  <Input
                    id="edit-imsi"
                    value={imsi}
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(e) => {
                      setImsi(e.target.value);
                    }}
                  />
                </FormField>
              </div>
            )}
            <GoogleMapPicker
              latitude={latitude}
              longitude={longitude}
              onLocationChange={(lat, lng) => {
                setLatitude(lat);
                setLongitude(lng);
              }}
            />
            {updateMutation.isError && siteError == null && (
              <SaveError error={updateMutation.error} />
            )}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                }}
              />
              <SaveButton access="stations:write" isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <div className="space-y-6">
            <DescriptionList layout="grid">
              {mainImage != null && mainImageUrl != null && (
                <div className="hidden md:block md:col-start-2 md:row-span-3 md:row-start-1">
                  <button
                    type="button"
                    className="rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    onClick={() => {
                      setHeaderViewerOpen(true);
                    }}
                  >
                    <img
                      src={mainImageUrl}
                      alt={station.stationId}
                      className="h-[150px] w-[200px] rounded-lg object-cover"
                    />
                  </button>
                </div>
              )}
              <DescriptionItem label={t('stations.site')}>
                {station.siteId != null ? (
                  <EntityLink to={`/sites/${station.siteId}`} className="text-link hover:underline">
                    {station.siteName ?? t('common.unnamedSite')}
                  </EntityLink>
                ) : (
                  '-'
                )}
              </DescriptionItem>
              <DescriptionItem label={t('common.status')}>
                {t(`status.${station.status}`, station.status)}
                {station.statusReason != null &&
                  (station.status === 'unavailable' || station.status === 'faulted') && (
                    <span className="block text-sm font-normal text-muted-foreground">
                      {t(`stations.statusReason.${station.statusReason}`, station.statusReason)}
                    </span>
                  )}
              </DescriptionItem>
              <DescriptionItem label={t('stations.lastFault')}>
                <StationFaultList stationId={station.id} timezone={siteTimezone} />
              </DescriptionItem>
              {hardwareFields}
              <DescriptionItem label={t('stations.ocppProtocol')}>
                {ocppVersionLabel(station.ocppProtocol) ?? '-'}
              </DescriptionItem>
              {simEnabled && (
                <>
                  <DescriptionItem label={t('stations.iccid')}>
                    {station.iccid ?? t('common.na')}
                  </DescriptionItem>
                  <DescriptionItem label={t('stations.imsi')}>
                    {station.imsi ?? t('common.na')}
                  </DescriptionItem>
                </>
              )}
              <DescriptionItem label={t('stations.simulator')}>
                {station.isSimulator ? t('common.yes') : t('common.no')}
              </DescriptionItem>
              <DescriptionItem label={t('stations.latitude')}>
                {station.latitude ?? '-'}
              </DescriptionItem>
              <DescriptionItem label={t('stations.longitude')}>
                {station.longitude ?? '-'}
              </DescriptionItem>
              <DescriptionItem label={t('stations.lastHeartbeat')}>
                {station.lastHeartbeat != null
                  ? formatDateTime(station.lastHeartbeat, siteTimezone)
                  : '-'}
              </DescriptionItem>
              <DescriptionItem label={t('common.created')}>
                {formatDateTime(station.createdAt, siteTimezone)}
              </DescriptionItem>
              <DescriptionItem label={t('common.lastUpdated')}>
                {formatDateTime(station.updatedAt, siteTimezone)}
              </DescriptionItem>
              <DescriptionItem
                label={t('stations.hoursOfOperation')}
                valueClassName="whitespace-pre-line"
              >
                {station.siteHoursOfOperation ?? '-'}
              </DescriptionItem>
              <DescriptionItem
                label={
                  <span className="flex items-center gap-1">
                    {t('stations.ocppUrl')}
                    <HelpTip
                      content={<div className="max-w-64">{t('stations.ocppUrlHelp')}</div>}
                    />
                  </span>
                }
              >
                {station.localControllerId != null ? (
                  <span className="text-muted-foreground">
                    {t('stations.ocppUrlViaController')}
                  </span>
                ) : OCPP_BASE_URL !== '' ? (
                  <CopyableId id={`${OCPP_BASE_URL}/${station.stationId}`} />
                ) : (
                  <span className="text-muted-foreground">
                    {t('stations.ocppUrlNotConfigured')}
                  </span>
                )}
              </DescriptionItem>
              <StationAiInsightsRow
                stationId={station.id}
                station={station}
                timezone={siteTimezone}
              />
            </DescriptionList>
          </div>
        )}
      </TabPanel>
      {headerViewerOpen && stationImages != null && stationImages.length > 0 && (
        <FileViewerDialog
          files={stationImages}
          currentIndex={stationImages.findIndex((img) => img.isMainImage)}
          onClose={() => {
            setHeaderViewerOpen(false);
          }}
          onNavigate={() => {}}
          getDownloadUrl={async (file) => {
            const res = await api.get<{ downloadUrl: string }>(
              `/v1/stations/${stationId}/images/${String(file.id)}/download-url`,
            );
            return res.downloadUrl;
          }}
        />
      )}
      <ConfirmDialog
        open={adoptConfirmOpen}
        onOpenChange={setAdoptConfirmOpen}
        title={t('stations.adoptSimulatorTitle')}
        description={t('stations.adoptSimulatorDescription', { stationId: station.stationId })}
        confirmLabel={t('stations.adoptSimulatorConfirm')}
        isPending={updateMutation.isPending}
        onConfirm={() => {
          setAdoptConfirmOpen(false);
          saveStation();
        }}
      />
      <ConfirmDialog
        open={blockConfirmOpen}
        onOpenChange={setBlockConfirmOpen}
        title={t('stations.blockStation')}
        description={t('stations.blockStationDescription')}
        confirmLabel={t('stations.blockStation')}
        onConfirm={() => {
          blockMutation.mutate();
        }}
      />
      <ConfirmDialog
        open={deleteConfirmOpen}
        onOpenChange={(open) => {
          setDeleteConfirmOpen(open);
          if (!open) deleteMutation.reset();
        }}
        title={t('stations.deleteStation')}
        description={t('stations.deleteStationDescription', { stationId: station.stationId })}
        confirmLabel={t('stations.deleteStation')}
        isPending={deleteMutation.isPending}
        confirmDisabledReason={
          canDelete || deleteMutation.isPending ? null : t('stations.deleteNoLongerPossible')
        }
        onConfirm={() => {
          deleteMutation.mutate();
          return false;
        }}
      >
        {!canDelete && !deleteMutation.isPending ? (
          <SaveError>{t('stations.deleteNoLongerPossible')}</SaveError>
        ) : (
          <SaveError error={deleteMutation.error} />
        )}
      </ConfirmDialog>
    </>
  );
}
