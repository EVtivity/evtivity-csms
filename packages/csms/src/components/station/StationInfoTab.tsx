// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ParseKeys } from 'i18next';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CopyableId } from '@/components/copyable-id';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { Checkbox } from '@/components/ui/checkbox';
import { SiteCombobox } from '@/components/site-combobox';
import { GoogleMapPicker } from '@/components/GoogleMapPicker';
import { FileViewerDialog } from '@/components/FileViewerDialog';
import { isValidIccid } from '@evtivity/lib/iccid';
import { api } from '@/lib/api';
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
import { stationSimKey } from '@/components/sim/sim-connectivity';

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
  unitCount?: number | undefined;
  usesUnits?: boolean | undefined;
  iccid: string | null;
  imsi: string | null;
  availability: string;
  onboardingStatus: string;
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
const SIM_NOT_ATTACHED_KEYS: Readonly<Record<string, ParseKeys>> = {
  attached_elsewhere: 'stations.sim.attachmentResult.attachedElsewhere',
  sim_inactive: 'stations.sim.attachmentResult.simInactive',
  attach_conflict: 'stations.sim.attachmentResult.attachConflict',
};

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
  const [model, setModel] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [siteId, setSiteId] = useState('');
  const [isSimulator, setIsSimulator] = useState(false);
  const [usesUnits, setUsesUnits] = useState(false);
  // Shown while Enable Station Units is on, and on a station that still uses units.
  const { stationUnitsEnabled } = useFeatureFlags().flags;
  const showUsesUnits = stationUnitsEnabled || station.usesUnits === true;
  // The station reports these at its boot, so the form keeps them read-only.
  const reportedNote = station.modelReported === true || station.serialNumberReported === true;
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [iccid, setIccid] = useState('');
  const [imsi, setImsi] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const canWriteStations = useHasPermission('stations:write');
  const canEditSim = simEnabled && canWriteStations;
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
      model?: string;
      serialNumber?: string;
      siteId?: string | null;
      isSimulator?: boolean;
      usesUnits?: boolean;
      latitude?: string;
      longitude?: string;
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
  });

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [adoptConfirmOpen, setAdoptConfirmOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: () => api.delete<Station>(`/v1/stations/${stationId}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      void navigate('/stations');
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  function startEdit(): void {
    setModel(station.model ?? '');
    setSerialNumber(station.serialNumber ?? '');
    setSiteId(station.siteId ?? '');
    setIsSimulator(station.isSimulator);
    setUsesUnits(station.usesUnits ?? false);
    setLatitude(station.latitude ?? '');
    setLongitude(station.longitude ?? '');
    setIccid(station.iccid ?? '');
    setImsi(station.imsi ?? '');
    setHasSubmitted(false);
    setEditing(true);
  }

  const simErrors: { iccid?: string; imsi?: string } = {};
  if (canEditSim && iccid.trim() !== '' && !isValidIccid(iccid.trim())) {
    simErrors.iccid = t('stations.sim.iccidInvalid');
  }
  if (canEditSim && imsi.trim() !== '' && !IMSI_PATTERN.test(imsi.trim())) {
    simErrors.imsi = t('stations.sim.imsiInvalid');
  }

  // Sent only when changed, so saving other fields never re-enters the ICCID.
  function simChanges(): { iccid?: string | null; imsi?: string | null } {
    if (!canEditSim) return {};
    const changes: { iccid?: string | null; imsi?: string | null } = {};
    if (iccid.trim() !== (station.iccid ?? ''))
      changes.iccid = iccid.trim() === '' ? null : iccid.trim();
    if (imsi.trim() !== (station.imsi ?? ''))
      changes.imsi = imsi.trim() === '' ? null : imsi.trim();
    return changes;
  }

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(simErrors).length > 0) return;
    // Marking a real station as a simulator hands its identity to the simulator
    // (security review OO-I3): the operator confirms it first.
    if (isSimulator && !station.isSimulator) {
      setAdoptConfirmOpen(true);
      return;
    }
    saveStation();
  }

  function saveStation(): void {
    updateMutation.mutate({
      ...simChanges(),
      ...(model !== '' && station.modelReported !== true ? { model } : {}),
      ...(serialNumber !== '' && station.serialNumberReported !== true ? { serialNumber } : {}),
      siteId: siteId !== '' ? siteId : null,
      isSimulator,
      ...(usesUnits !== (station.usesUnits ?? false) ? { usesUnits } : {}),
      ...(latitude.trim() !== '' ? { latitude } : {}),
      ...(longitude.trim() !== '' ? { longitude } : {}),
    });
  }

  const hardwareFields = (
    <>
      <div>
        <dt className="text-muted-foreground">{t('stations.vendor')}</dt>
        <dd className="font-medium">{station.vendorName ?? '-'}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('stations.model')}</dt>
        <dd className="font-medium">{station.model ?? '-'}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('stations.serialNumber')}</dt>
        <dd className="font-medium">{station.serialNumber ?? '-'}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('stations.firmware')}</dt>
        <dd className="font-medium">{station.firmwareVersion ?? '-'}</dd>
      </div>
    </>
  );

  return (
    <>
      <TabPanel
        title={t('common.details')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {!editing && <EditButton label={t('common.edit')} onClick={startEdit} />}
            <RemoveButton
              label={t('common.remove')}
              onClick={() => {
                setDeleteConfirmOpen(true);
              }}
              disabled={deleteMutation.isPending}
            />
          </div>
        }
      >
        {editing ? (
          <form onSubmit={handleSave} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="edit-model" className="leading-6">
                {t('stations.model')}
              </Label>
              <Input
                id="edit-model"
                value={model}
                disabled={station.modelReported === true}
                aria-describedby={reportedNote ? 'edit-reported-note' : undefined}
                onChange={(e) => {
                  setModel(e.target.value);
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-serial" className="leading-6">
                {t('stations.serialNumber')}
              </Label>
              <Input
                id="edit-serial"
                value={serialNumber}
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
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-site" className="leading-6">
                {t('stations.site')}
              </Label>
              <SiteCombobox
                id="edit-site"
                value={siteId}
                valueLabel={
                  siteId !== '' && siteId === station.siteId ? station.siteName : undefined
                }
                placeholder={t('common.noSite')}
                onChange={(id) => {
                  setSiteId(id);
                }}
              />
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="edit-simulator"
                checked={isSimulator}
                onChange={(e) => {
                  setIsSimulator(e.target.checked);
                }}
              />
              <Label htmlFor="edit-simulator">{t('stations.isSimulator')}</Label>
            </div>
            {showUsesUnits && (
              <StationUsesUnitsField
                id="edit-uses-units"
                checked={usesUnits}
                onCheckedChange={setUsesUnits}
              />
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <div className="grid gap-2">
                <Label htmlFor="edit-latitude">{t('stations.latitude')}</Label>
                <DecimalInput
                  id="edit-latitude"
                  value={latitude}
                  onChange={setLatitude}
                  placeholder="43.338131"
                  allowNegative
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="edit-longitude">{t('stations.longitude')}</Label>
                <DecimalInput
                  id="edit-longitude"
                  value={longitude}
                  onChange={setLongitude}
                  placeholder="-73.695849"
                  allowNegative
                />
              </div>
            </div>
            {canEditSim && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <div className="grid gap-2">
                  <Label htmlFor="edit-iccid">{t('stations.iccid')}</Label>
                  <Input
                    id="edit-iccid"
                    value={iccid}
                    inputMode="numeric"
                    autoComplete="off"
                    className={hasSubmitted && simErrors.iccid != null ? 'border-destructive' : ''}
                    onChange={(e) => {
                      setIccid(e.target.value);
                    }}
                  />
                  {hasSubmitted && simErrors.iccid != null && (
                    <p className="text-sm text-destructive">{simErrors.iccid}</p>
                  )}
                  <p className="text-xs text-muted-foreground">{t('stations.sim.iccidHint')}</p>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-imsi">{t('stations.imsi')}</Label>
                  <Input
                    id="edit-imsi"
                    value={imsi}
                    inputMode="numeric"
                    autoComplete="off"
                    className={hasSubmitted && simErrors.imsi != null ? 'border-destructive' : ''}
                    onChange={(e) => {
                      setImsi(e.target.value);
                    }}
                  />
                  {hasSubmitted && simErrors.imsi != null && (
                    <p className="text-sm text-destructive">{simErrors.imsi}</p>
                  )}
                  <p className="text-xs text-muted-foreground">{t('stations.sim.imsiHint')}</p>
                </div>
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
            {updateMutation.isError && (
              <p className="text-sm text-destructive">{getErrorMessage(updateMutation.error, t)}</p>
            )}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                }}
              />
              <SaveButton isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <div className="space-y-6">
            <dl className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
              {mainImage != null && mainImageUrl != null && (
                <div className="hidden md:block md:col-start-2 md:row-span-3 md:row-start-1">
                  <img
                    src={mainImageUrl}
                    alt={station.stationId}
                    className="h-[150px] w-[200px] rounded-lg object-cover cursor-pointer"
                    onClick={() => {
                      setHeaderViewerOpen(true);
                    }}
                  />
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">{t('stations.site')}</dt>
                <dd className="font-medium">
                  {station.siteId != null ? (
                    <Link to={`/sites/${station.siteId}`} className="text-link hover:underline">
                      {station.siteName ?? t('common.unnamedSite')}
                    </Link>
                  ) : (
                    '-'
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('common.status')}</dt>
                <dd className="font-medium">
                  {t(`status.${station.status}`, station.status)}
                  {station.statusReason != null &&
                    (station.status === 'unavailable' || station.status === 'faulted') && (
                      <span className="block text-sm font-normal text-muted-foreground">
                        {t(`stations.statusReason.${station.statusReason}`, station.statusReason)}
                      </span>
                    )}
                </dd>
              </div>
              {hardwareFields}
              <div>
                <dt className="text-muted-foreground">{t('stations.ocppProtocol')}</dt>
                <dd className="font-medium">{station.ocppProtocol ?? '-'}</dd>
              </div>
              {simEnabled && (
                <>
                  <div>
                    <dt className="text-muted-foreground">{t('stations.iccid')}</dt>
                    <dd className="font-medium break-all">{station.iccid ?? t('common.na')}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t('stations.imsi')}</dt>
                    <dd className="font-medium break-all">{station.imsi ?? t('common.na')}</dd>
                  </div>
                </>
              )}
              <div>
                <dt className="text-muted-foreground">{t('stations.simulator')}</dt>
                <dd className="font-medium">
                  {station.isSimulator ? t('common.yes') : t('common.no')}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('stations.latitude')}</dt>
                <dd className="font-medium">{station.latitude ?? '-'}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('stations.longitude')}</dt>
                <dd className="font-medium">{station.longitude ?? '-'}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('stations.lastHeartbeat')}</dt>
                <dd className="font-medium">
                  {station.lastHeartbeat != null
                    ? formatDateTime(station.lastHeartbeat, siteTimezone)
                    : '-'}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('common.created')}</dt>
                <dd className="font-medium">{formatDateTime(station.createdAt, siteTimezone)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('common.lastUpdated')}</dt>
                <dd className="font-medium">{formatDateTime(station.updatedAt, siteTimezone)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t('stations.hoursOfOperation')}</dt>
                <dd className="font-medium whitespace-pre-line">
                  {station.siteHoursOfOperation ?? '-'}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground flex items-center gap-1">
                  {t('stations.ocppUrl')}
                  <InfoTooltip
                    content={<div className="max-w-64">{t('stations.ocppUrlHelp')}</div>}
                  />
                </dt>
                <dd className="font-medium">
                  {OCPP_BASE_URL !== '' ? (
                    <CopyableId id={`${OCPP_BASE_URL}/${station.stationId}`} variant="detail" />
                  ) : (
                    <span className="text-muted-foreground">
                      {t('stations.ocppUrlNotConfigured')}
                    </span>
                  )}
                </dd>
              </div>
              <StationAiInsightsRow
                stationId={station.id}
                station={station}
                timezone={siteTimezone}
              />
            </dl>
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
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title={t('stations.blockStation')}
        description={t('stations.blockStationDescription')}
        confirmLabel={t('stations.blockStation')}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      />
    </>
  );
}
