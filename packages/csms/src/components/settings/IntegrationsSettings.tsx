// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { useTab } from '@/hooks/use-tab';
import { AutochargeSettings } from '@/components/settings/AutochargeSettings';
import { RfidSelfServiceSettings } from '@/components/settings/RfidSelfServiceSettings';
import { SessionsAtOnceSettings } from '@/components/settings/SessionsAtOnceSettings';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { getErrorMessage } from '@/lib/error-message';
import { ReservationSettings } from '@/components/settings/ReservationSettings';
import { GoogleMapPicker } from '@/components/GoogleMapPicker';
import { StationMessageSettings } from '@/components/settings/StationMessageSettings';
import { MaintenanceMessageSettings } from '@/components/settings/MaintenanceMessageSettings';
import { PortalRegistrationSettings } from '@/components/settings/PortalRegistrationSettings';
import { PncLocalCaSection } from '@/components/settings/PncLocalCaSection';
import { StationUnitsSettings } from '@/components/settings/StationUnitsSettings';
import { LocalControllerSettings } from '@/components/settings/LocalControllerSettings';
import { LocalControllerCaSettings } from '@/components/settings/LocalControllerCaSettings';
import { LocalControllerRootCaSettings } from '@/components/settings/LocalControllerRootCaSettings';
import { FleetCreditReservationSettings } from '@/components/settings/FleetCreditReservationSettings';
import { BusDepotSystemsSettings } from './BusDepotSystemsSettings';
import { SimProvidersSettings } from '@/components/settings/SimProvidersSettings';
import { OcppDataPlanSettings } from '@/components/settings/OcppDataPlanSettings';
import { StorageSettings, STORAGE_TAB_PARAM } from '@/components/settings/StorageSettings';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SavedMessage, StatusMessage } from '@/components/saved-message';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave } from '@/hooks/use-settings-save';
import {
  NumberSettingField,
  NumberSettingForm,
  numberSettingText,
  numberSettingTextError,
} from './NumberSettingField';
import { checkedTextSetting } from '@evtivity/lib/text-settings';
import { StoredSecretInput } from './StoredSecretInput';
import { secretChange, secretField, settingSecret } from './stored-secret';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';

// A bus depot system opened in place belongs to its sub tab; another sub tab drops it.
const SUB_TAB_CLEARS = ['depotSystem', 'depotTab', STORAGE_TAB_PARAM];

function isSentryDsnValid(text: string): boolean {
  return checkedTextSetting('sentry.dsn')?.valid(text.trim()) !== false;
}

/** A setter for one field of a card's values. */
function field<T extends object, K extends keyof T>(
  set: Dispatch<SetStateAction<T>>,
  key: K,
): (value: T[K]) => void {
  return (value) => {
    set((prev) => ({ ...prev, [key]: value }));
  };
}

interface IntegrationsSettingsProps {
  settings: Record<string, unknown> | undefined;
}

/** The Plug and Charge form as the fields of the route, without the secret. */
function pncBody(form: {
  provider: string;
  hubjectBaseUrl: string;
  hubjectClientId: string;
  hubjectTokenUrl: string;
  warningDays: string;
  criticalDays: string;
  ocspAllowedHosts: string;
  emaidCountry: string;
  emaidProviderId: string;
}) {
  return {
    provider: form.provider,
    hubjectBaseUrl: form.hubjectBaseUrl,
    hubjectClientId: form.hubjectClientId,
    hubjectTokenUrl: form.hubjectTokenUrl,
    expirationWarningDays: Number(form.warningDays),
    expirationCriticalDays: Number(form.criticalDays),
    ocspAllowedPrivateHosts: form.ocspAllowedHosts
      .split(/[\s,]+/)
      .map((h) => h.trim())
      .filter((h) => h !== ''),
    localEmaidCountry: form.emaidCountry,
    localEmaidProviderId: form.emaidProviderId,
  };
}

export function IntegrationsSettings({ settings }: IntegrationsSettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Most cards save through PUT /v1/settings/:key (settings.system:write); Plug
  // and Charge through /v1/pnc/settings (settings.integrations:write). Both need every site.
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const canReadLocalControllerCa = useHasCompanyWidePermission('settings.system:read');
  const canWriteIntegrations = useHasCompanyWidePermission('settings.integrations:write');

  const [subTabParam, setIntegrationsSubTab] = useTab('ocppDefaults', 'sub', SUB_TAB_CLEARS);
  // The Storage tab had the id s3 (S3 Bucket); old links still open it.
  const integrationsSubTab = subTabParam === 's3' ? 'storage' : subTabParam;
  // Once opened, the Storage tab stays mounted, so its unsaved edits survive a sub tab switch.
  const [storageVisited, setStorageVisited] = useState(integrationsSubTab === 'storage');
  if (integrationsSubTab === 'storage' && !storageVisited) setStorageVisited(true);

  /** Whether every number of a card can be saved as typed; the fields show what is wrong. */
  const numbersValid = (texts: Record<string, string>): boolean =>
    Object.entries(texts).every(([key, text]) => numberSettingTextError(key, text, t) == null);
  const str = (key: string): string => {
    const v = settings?.[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const hostList = (v: unknown): string =>
    Array.isArray(v) ? v.filter((h) => typeof h === 'string').join('\n') : '';

  // Each card holds the stored values until it is edited: a settings reload
  // (another card's save, window focus) replaces a card only while it is clean.

  // FTP state
  const [ftp, setFtp, takeFtpLoad, ftpTaken] = useLoadedValues({
    host: str('ftp.host'),
    port: numberSettingText(settings, 'ftp.port'),
    username: str('ftp.username'),
    password: '',
    path: str('ftp.path'),
  });
  const {
    host: ftpHost,
    port: ftpPort,
    username: ftpUsername,
    password: ftpPassword,
    path: ftpPath,
  } = ftp;
  const setFtpHost = field(setFtp, 'host');
  const setFtpPort = field(setFtp, 'port');
  const setFtpUsername = field(setFtp, 'username');
  const setFtpPassword = field(setFtp, 'password');
  const setFtpPath = field(setFtp, 'path');
  // The GET never returns a stored secret (security case 759): a stored one
  // shows as configured, typing replaces it, and Remove clears it on save.
  const ftpSecret = settingSecret(settings, 'ftp.passwordEnc');
  const [ftpRemoving, setFtpRemoving] = useState(false);
  const [ftpSubmitted, setFtpSubmitted] = useState(false);

  // Feature toggles: each saves at once, and shows the new state while its save runs.
  const [features, setFeatures] = useLoadedValues({
    reservation: settings?.['reservation.enabled'] !== false,
    support: settings?.['support.enabled'] !== false,
    fleet: settings?.['fleet.enabled'] !== false,
    fleetCharging: settings?.['fleetCharging.enabled'] === true,
    guest: settings?.['guest.enabled'] !== false,
  });
  const {
    reservation: reservationEnabled,
    support: supportEnabled,
    fleet: fleetEnabled,
    fleetCharging: fleetChargingEnabled,
    guest: guestChargingEnabled,
  } = features;
  const setReservationEnabled = field(setFeatures, 'reservation');
  const setSupportEnabled = field(setFeatures, 'support');
  const setFleetEnabled = field(setFeatures, 'fleet');
  const setFleetChargingEnabled = field(setFeatures, 'fleetCharging');
  const setGuestChargingEnabled = field(setFeatures, 'guest');

  const [guestLimits, setGuestLimits, takeGuestLimitsLoad, guestLimitsBase] = useLoadedValues({
    starts: numberSettingText(settings, 'guest.startsPerIpPerHour'),
    declines: numberSettingText(settings, 'guest.declinesPerIpPerHour'),
  });
  const { starts: guestStartsPerIp, declines: guestDeclinesPerIp } = guestLimits;
  const [guestLimitsSubmitted, setGuestLimitsSubmitted] = useState(false);
  const setGuestStartsPerIp = field(setGuestLimits, 'starts');
  const setGuestDeclinesPerIp = field(setGuestLimits, 'declines');

  // Pricing: on unless stored as false, as the server reads it (isSplitBillingEnabled).
  const [pricing, setPricing, takePricingLoad] = useLoadedValues({
    splitBilling: settings?.['pricing.splitBillingEnabled'] !== false,
  });
  const splitBillingEnabled = pricing.splitBilling;
  const setSplitBillingEnabled = field(setPricing, 'splitBilling');

  // Google Maps
  const mapsSecret = settingSecret(settings, 'googleMaps.apiKeyEnc');
  const [mapsRemoving, setMapsRemoving] = useState(false);
  const [mapsSubmitted, setMapsSubmitted] = useState(false);
  const [maps, setMaps, takeMapsLoad, mapsTaken] = useLoadedValues({
    apiKey: '',
    lat: numberSettingText(settings, 'googleMaps.defaultLat'),
    lng: numberSettingText(settings, 'googleMaps.defaultLng'),
    zoom: numberSettingText(settings, 'googleMaps.defaultZoom'),
  });
  const {
    apiKey: googleMapsApiKey,
    lat: googleMapsDefaultLat,
    lng: googleMapsDefaultLng,
    zoom: googleMapsDefaultZoom,
  } = maps;
  const setGoogleMapsApiKey = field(setMaps, 'apiKey');
  const setGoogleMapsDefaultLat = field(setMaps, 'lat');
  const setGoogleMapsDefaultLng = field(setMaps, 'lng');
  const setGoogleMapsDefaultZoom = field(setMaps, 'zoom');

  // Sentry
  const storedSentryDsn = settings?.['sentry.dsn'];
  const storedSentryEnv = settings?.['sentry.environment'];
  const [sentry, setSentry, takeSentryLoad, sentryBase] = useLoadedValues({
    enabled: settings?.['sentry.enabled'] === true,
    dsn: typeof storedSentryDsn === 'string' ? storedSentryDsn : '',
    environment: typeof storedSentryEnv === 'string' ? storedSentryEnv : 'production',
  });
  const { enabled: sentryEnabled, dsn: sentryDsn, environment: sentryEnvironment } = sentry;
  const [sentrySubmitted, setSentrySubmitted] = useState(false);
  const setSentryEnabled = field(setSentry, 'enabled');
  const setSentryDsn = field(setSentry, 'dsn');
  const setSentryEnvironment = field(setSentry, 'environment');

  // OCPP defaults
  const [ocppDefaults, setOcppDefaults, takeOcppDefaultsLoad, ocppDefaultsBase] = useLoadedValues({
    offlineCommandTtlHours: numberSettingText(settings, 'ocpp.offlineCommandTtlHours'),
    approvalRequired: settings?.['ocpp.registrationPolicy'] !== 'open',
  });
  const {
    offlineCommandTtlHours: ocppOfflineCommandTtlHours,
    approvalRequired: ocppApprovalRequired,
  } = ocppDefaults;
  const setOcppOfflineCommandTtlHours = field(setOcppDefaults, 'offlineCommandTtlHours');
  const setOcppApprovalRequired = field(setOcppDefaults, 'approvalRequired');
  const [ocppDefaultsSubmitted, setOcppDefaultsSubmitted] = useState(false);

  // PnC
  const { data: pncSettings } = useQuery({
    queryKey: ['pnc-settings'],
    queryFn: () => api.get<Record<string, unknown>>('/v1/pnc/settings'),
  });

  const [pncSubmitted, setPncSubmitted] = useState(false);
  const pncEnabled = pncSettings != null && pncSettings['pnc.enabled'] === true;
  const pncStr = (key: string): string => {
    const v = pncSettings?.[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const [pnc, setPnc, takePncLoad, pncBase] = useLoadedValues({
    provider: pncStr('pnc.provider') || 'manual',
    hubjectBaseUrl: pncStr('pnc.hubject.baseUrl'),
    hubjectClientId: pncStr('pnc.hubject.clientId'),
    hubjectClientSecret: '',
    hubjectTokenUrl: pncStr('pnc.hubject.tokenUrl'),
    warningDays: pncStr('pnc.expirationWarningDays') || '30',
    criticalDays: pncStr('pnc.expirationCriticalDays') || '7',
    ocspAllowedHosts: hostList(pncSettings?.['pnc.ocsp.allowedPrivateHosts']),
    emaidCountry: pncStr('pnc.local.emaidCountry'),
    emaidProviderId: pncStr('pnc.local.emaidProviderId'),
  });
  const {
    provider: pncProvider,
    hubjectBaseUrl: pncHubjectBaseUrl,
    hubjectClientId: pncHubjectClientId,
    hubjectClientSecret: pncHubjectClientSecret,
    hubjectTokenUrl: pncHubjectTokenUrl,
    warningDays: pncWarningDays,
    criticalDays: pncCriticalDays,
    ocspAllowedHosts: pncOcspAllowedHosts,
    emaidCountry: pncEmaidCountry,
    emaidProviderId: pncEmaidProviderId,
  } = pnc;
  const setPncProvider = field(setPnc, 'provider');
  const setPncHubjectBaseUrl = field(setPnc, 'hubjectBaseUrl');
  const setPncHubjectClientId = field(setPnc, 'hubjectClientId');
  const setPncHubjectClientSecret = field(setPnc, 'hubjectClientSecret');
  const setPncHubjectTokenUrl = field(setPnc, 'hubjectTokenUrl');
  const setPncWarningDays = field(setPnc, 'warningDays');
  const setPncCriticalDays = field(setPnc, 'criticalDays');
  const setPncOcspAllowedHosts = field(setPnc, 'ocspAllowedHosts');
  const setPncEmaidCountry = field(setPnc, 'emaidCountry');
  const setPncEmaidProviderId = field(setPnc, 'emaidProviderId');

  const roamingEnabled = settings != null && settings['roaming.enabled'] === true;

  // Each card writes only the fields the user changed.
  const saveFtp = useSettingsSave(ftpTaken);
  const saveOcppDefaults = useSettingsSave(ocppDefaultsBase);
  const saveGuestLimits = useSettingsSave(guestLimitsBase);
  const saveMaps = useSettingsSave(mapsTaken);
  const saveSentry = useSettingsSave(sentryBase);

  // Mutations
  const ftpMutation = useMutation({
    mutationFn: (vals: {
      host: string;
      port: string;
      username: string;
      password?: string;
      path: string;
    }) =>
      saveFtp(
        {
          'ftp.host': vals.host,
          'ftp.port': Number(vals.port),
          'ftp.username': vals.username,
          ...(vals.password !== undefined ? { 'ftp.passwordEnc': vals.password } : {}),
          'ftp.path': vals.path,
        },
        {
          'ftp.host': ftpTaken.host,
          'ftp.port': Number(ftpTaken.port),
          'ftp.username': ftpTaken.username,
          'ftp.path': ftpTaken.path,
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const roamingMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (enabled: boolean) => api.put('/v1/settings/roaming.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const reservationMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (enabled: boolean) =>
      api.put('/v1/settings/reservation.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const supportMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (enabled: boolean) => api.put('/v1/settings/support.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  // A failed save puts the switch back and says why.
  const fleetMutation = useMutation({
    mutationFn: (enabled: boolean) => api.put('/v1/settings/fleet.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err: unknown, enabled: boolean) => {
      setFleetEnabled(!enabled);
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  const fleetChargingMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      api.put('/v1/settings/fleetCharging.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['site-charging-plan'] });
    },
    onError: (err: unknown, enabled: boolean) => {
      setFleetChargingEnabled(!enabled);
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  const guestChargingMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (enabled: boolean) => api.put('/v1/settings/guest.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const ocppDefaultsMutation = useMutation({
    mutationFn: (vals: { offlineCommandTtlHours: number; approvalRequired: boolean }) =>
      saveOcppDefaults(
        {
          'ocpp.offlineCommandTtlHours': vals.offlineCommandTtlHours,
          'ocpp.registrationPolicy': vals.approvalRequired ? 'approval-required' : 'open',
        },
        {
          'ocpp.offlineCommandTtlHours': Number(ocppDefaultsBase.offlineCommandTtlHours),
          'ocpp.registrationPolicy': ocppDefaultsBase.approvalRequired
            ? 'approval-required'
            : 'open',
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const guestLimitsMutation = useMutation({
    mutationFn: (limits: { starts: number; declines: number }) =>
      saveGuestLimits(
        {
          'guest.startsPerIpPerHour': limits.starts,
          'guest.declinesPerIpPerHour': limits.declines,
        },
        {
          'guest.startsPerIpPerHour': Number(guestLimitsBase.starts),
          'guest.declinesPerIpPerHour': Number(guestLimitsBase.declines),
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const googleMapsMutation = useMutation({
    mutationFn: (vals: {
      apiKey?: string;
      defaultLat: string;
      defaultLng: string;
      defaultZoom: string;
    }) =>
      saveMaps(
        {
          ...(vals.apiKey !== undefined ? { 'googleMaps.apiKeyEnc': vals.apiKey } : {}),
          'googleMaps.defaultLat': vals.defaultLat,
          'googleMaps.defaultLng': vals.defaultLng,
          'googleMaps.defaultZoom': vals.defaultZoom,
        },
        {
          'googleMaps.defaultLat': mapsTaken.lat,
          'googleMaps.defaultLng': mapsTaken.lng,
          'googleMaps.defaultZoom': mapsTaken.zoom,
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const sentryMutation = useMutation({
    mutationFn: (vals: { enabled: boolean; dsn: string; environment: string }) =>
      saveSentry(
        {
          'sentry.enabled': vals.enabled,
          'sentry.dsn': vals.dsn,
          'sentry.environment': vals.environment,
        },
        {
          'sentry.enabled': sentryBase.enabled,
          'sentry.dsn': sentryBase.dsn,
          'sentry.environment': sentryBase.environment,
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const pncToggleMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (enabled: boolean) => api.put('/v1/pnc/settings', { enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const pncSaveMutation = useMutation({
    // The edited fields only: the API keeps the others.
    mutationFn: (vals: Partial<ReturnType<typeof pncBody>> & { hubjectClientSecret?: string }) =>
      api.put('/v1/pnc/settings', vals),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-settings'] });
    },
  });

  const pncTestMutation = useMutation({
    mutationFn: () => api.post('/v1/pnc/settings/test-provider', {}),
  });

  const pricingSettingsMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (vals: { splitBillingEnabled: boolean }) =>
      api.put('/v1/settings/pricing.splitBillingEnabled', { value: vals.splitBillingEnabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  return (
    <Tabs value={integrationsSubTab} onValueChange={setIntegrationsSubTab}>
      <TabsList>
        <TabsTrigger value="ocppDefaults">{t('settings.ocppDefaults')}</TabsTrigger>
        <TabsTrigger value="station">{t('settings.station.title')}</TabsTrigger>
        <TabsTrigger value="roaming">{t('settings.roaming')}</TabsTrigger>
        <TabsTrigger value="pnc">{t('settings.pnc')}</TabsTrigger>
        <TabsTrigger value="autocharge">{t('settings.autocharge')}</TabsTrigger>
        <TabsTrigger value="reservation">{t('settings.reservation')}</TabsTrigger>
        <TabsTrigger value="support">{t('settings.support')}</TabsTrigger>
        <TabsTrigger value="rfidCards">{t('settings.rfidCards')}</TabsTrigger>
        <TabsTrigger value="fleet">{t('settings.fleet')}</TabsTrigger>
        <TabsTrigger value="depot-systems">{t('depotSystems.tab')}</TabsTrigger>
        <TabsTrigger value="guest">{t('settings.guestCharging')}</TabsTrigger>
        <TabsTrigger value="portalRegistration">{t('settings.portalRegistration.tab')}</TabsTrigger>
        <TabsTrigger value="idling">{t('settings.idling')}</TabsTrigger>
        <TabsTrigger value="session">{t('settings.session')}</TabsTrigger>
        <TabsTrigger value="pricing">{t('settings.pricingSettings')}</TabsTrigger>
        <TabsTrigger value="messages">{t('settings.messagesTab')}</TabsTrigger>
        <TabsTrigger value="simProviders">{t('settings.sim.tab')}</TabsTrigger>
        <TabsTrigger value="storage">{t('settings.storage.title')}</TabsTrigger>
        <TabsTrigger value="ftp">{t('settings.ftpServer')}</TabsTrigger>
        <TabsTrigger value="googleMaps">{t('settings.googleMaps')}</TabsTrigger>
        <TabsTrigger value="sentry">{t('settings.sentry')}</TabsTrigger>
      </TabsList>
      <TabsContent value="ocppDefaults" className="mt-4 space-y-6">
        <OcppDataPlanSettings settings={settings} />

        <Card>
          <CardHeader>
            <CardTitle>{t('settings.ocppCsmsConfigTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('settings.ocppCsmsConfigDescription')}
            </p>
            <div className="grid gap-4 max-w-lg">
              <NumberSettingField
                settingKey="ocpp.offlineCommandTtlHours"
                id="ocpp-offline-command-ttl"
                label={t('settings.ocppOfflineCommandTtl')}
                help={t('settings.ocppOfflineCommandTtlHelp')}
                value={ocppOfflineCommandTtlHours}
                onChange={setOcppOfflineCommandTtlHours}
                submitted={ocppDefaultsSubmitted}
                disabled={!canWriteSystem}
              />
              <SettingToggleRow
                id="ocpp-approval-required"
                label={t('settings.ocppApprovalRequired')}
                description={t('settings.ocppApprovalRequiredHelp')}
                checked={ocppApprovalRequired}
                disabled={!canWriteSystem}
                onCheckedChange={() => {
                  setOcppApprovalRequired(!ocppApprovalRequired);
                }}
              />
            </div>
          </CardContent>
        </Card>

        <SaveButton
          access={canWriteSystem}
          isPending={ocppDefaultsMutation.isPending}
          type="button"
          onClick={() => {
            setOcppDefaultsSubmitted(true);
            ocppDefaultsMutation.reset();
            if (numbersValid({ 'ocpp.offlineCommandTtlHours': ocppOfflineCommandTtlHours })) {
              ocppDefaultsMutation.mutate(
                {
                  offlineCommandTtlHours: Number(ocppOfflineCommandTtlHours),
                  approvalRequired: ocppApprovalRequired,
                },
                {
                  onSuccess: () => {
                    takeOcppDefaultsLoad(ocppDefaults);
                  },
                },
              );
            }
          }}
        />
        {ocppDefaultsMutation.isSuccess && <SavedMessage />}
        {ocppDefaultsMutation.isError && <SaveError error={ocppDefaultsMutation.error} />}
      </TabsContent>
      <TabsContent value="roaming" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.roaming')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.roamingDescription')}</p>

            <SettingToggleRow
              label={t('settings.roamingEnabled')}
              offDescription={t('settings.roamingOffDescription')}
              checked={roamingEnabled}
              onCheckedChange={
                canWriteSystem
                  ? () => {
                      roamingMutation.mutate(!roamingEnabled);
                    }
                  : undefined
              }
              disabled={!canWriteSystem || roamingMutation.isPending}
            />
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="pnc" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.pnc')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.pncDescription')}</p>

            <SettingToggleRow
              label={t('settings.pncEnabled')}
              offDescription={t('settings.pncOffDescription')}
              checked={pncEnabled}
              onCheckedChange={
                canWriteIntegrations
                  ? () => {
                      pncToggleMutation.mutate(!pncEnabled);
                    }
                  : undefined
              }
              disabled={!canWriteIntegrations || pncToggleMutation.isPending}
            />

            {pncEnabled && (
              <>
                <div className="grid gap-4 sm:grid-cols-2 items-start">
                  <FormField id="pnc-provider" label={t('settings.pncProvider')}>
                    <Select
                      id="pnc-provider"
                      value={pncProvider}
                      onChange={(e) => {
                        setPncProvider(e.target.value);
                      }}
                    >
                      <option value="manual">{t('settings.pncProviderManual')}</option>
                      <option value="hubject">{t('settings.pncProviderHubject')}</option>
                      <option value="local">{t('settings.pncProviderLocal')}</option>
                    </Select>
                  </FormField>

                  <NumberSettingField
                    settingKey="pnc.expirationWarningDays"
                    id="pnc-warning-days"
                    label={t('settings.pncExpirationWarningDays')}
                    value={pncWarningDays}
                    onChange={setPncWarningDays}
                    submitted={pncSubmitted}
                    disabled={!canWriteIntegrations}
                  />

                  <NumberSettingField
                    settingKey="pnc.expirationCriticalDays"
                    id="pnc-critical-days"
                    label={t('settings.pncExpirationCriticalDays')}
                    value={pncCriticalDays}
                    onChange={setPncCriticalDays}
                    submitted={pncSubmitted}
                    disabled={!canWriteIntegrations}
                  />
                </div>

                <FormField
                  id="pnc-ocsp-allowed-hosts"
                  label={t('settings.pncOcspAllowedPrivateHosts')}
                  help={t('settings.pncOcspAllowedPrivateHostsHint')}
                >
                  <Textarea
                    id="pnc-ocsp-allowed-hosts"
                    rows={3}
                    value={pncOcspAllowedHosts}
                    onChange={(e) => {
                      setPncOcspAllowedHosts(e.target.value);
                    }}
                    placeholder="ocsp.internal.example"
                  />
                </FormField>

                {pncProvider === 'local' && (
                  <PncLocalCaSection
                    emaidCountry={pncEmaidCountry}
                    emaidProviderId={pncEmaidProviderId}
                    onEmaidCountryChange={setPncEmaidCountry}
                    onEmaidProviderIdChange={setPncEmaidProviderId}
                  />
                )}

                {pncProvider === 'hubject' && (
                  <div className="grid gap-4 sm:grid-cols-2 items-start">
                    <FormField id="pnc-hubject-base-url" label={t('settings.pncHubjectBaseUrl')}>
                      <Input
                        id="pnc-hubject-base-url"
                        value={pncHubjectBaseUrl}
                        onChange={(e) => {
                          setPncHubjectBaseUrl(e.target.value);
                        }}
                        placeholder="https://open.plugncharge-test.hubject.com"
                      />
                    </FormField>

                    <FormField id="pnc-hubject-client-id" label={t('settings.pncHubjectClientId')}>
                      <Input
                        id="pnc-hubject-client-id"
                        value={pncHubjectClientId}
                        onChange={(e) => {
                          setPncHubjectClientId(e.target.value);
                        }}
                      />
                    </FormField>

                    <FormField
                      id="pnc-hubject-client-secret"
                      label={t('settings.pncHubjectClientSecret')}
                    >
                      <StoredSecretInput
                        id="pnc-hubject-client-secret"
                        value={pncHubjectClientSecret}
                        onChange={setPncHubjectClientSecret}
                        secret={settingSecret(pncSettings, 'pnc.hubject.clientSecretEnc')}
                        removing={false}
                        onRemovingChange={() => undefined}
                        removable={false}
                        canWrite={canWriteIntegrations}
                      />
                    </FormField>

                    <FormField id="pnc-hubject-token-url" label={t('settings.pncHubjectTokenUrl')}>
                      <Input
                        id="pnc-hubject-token-url"
                        value={pncHubjectTokenUrl}
                        onChange={(e) => {
                          setPncHubjectTokenUrl(e.target.value);
                        }}
                        placeholder="https://hubject.b2clogin.com/.../oauth2/v2.0/token"
                      />
                    </FormField>
                  </div>
                )}

                <div className="flex justify-start gap-2">
                  <SaveButton
                    access={canWriteIntegrations}
                    isPending={pncSaveMutation.isPending}
                    type="button"
                    onClick={() => {
                      setPncSubmitted(true);
                      if (
                        !numbersValid({
                          'pnc.expirationWarningDays': pncWarningDays,
                          'pnc.expirationCriticalDays': pncCriticalDays,
                        })
                      ) {
                        pncSaveMutation.reset();
                        return;
                      }
                      const { localEmaidCountry, localEmaidProviderId, ...edited } = changedFields(
                        pncBody(pnc),
                        pncBody(pncBase),
                      );
                      pncSaveMutation.mutate(
                        {
                          ...edited,
                          // Shown with the own certificate authority only.
                          ...(pncProvider === 'local'
                            ? {
                                ...(localEmaidCountry != null ? { localEmaidCountry } : {}),
                                ...(localEmaidProviderId != null ? { localEmaidProviderId } : {}),
                              }
                            : {}),
                          // Sent only when typed: the GET never returns the
                          // stored secret (case 759), and an empty field keeps
                          // it. It goes with the addresses it was typed for.
                          ...(pncHubjectClientSecret.trim() !== ''
                            ? {
                                hubjectClientSecret: pncHubjectClientSecret.trim(),
                                hubjectBaseUrl: pncHubjectBaseUrl,
                                hubjectTokenUrl: pncHubjectTokenUrl,
                              }
                            : {}),
                        },
                        {
                          onSuccess: () => {
                            takePncLoad({ ...pnc, hubjectClientSecret: '' });
                            setPncHubjectClientSecret('');
                          },
                        },
                      );
                    }}
                  />
                  {canWriteIntegrations && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        pncTestMutation.mutate();
                      }}
                      disabled={pncTestMutation.isPending}
                      className="relative"
                    >
                      <ButtonPendingLabel pending={pncTestMutation.isPending}>
                        {t('settings.pncTestConnection')}
                      </ButtonPendingLabel>
                    </Button>
                  )}
                </div>
                {pncSaveMutation.isSuccess && <SavedMessage>{t('settings.pncSaved')}</SavedMessage>}
                {pncSaveMutation.isError && (
                  <SaveError>
                    {getErrorMessage(pncSaveMutation.error, t, 'settings.pncSaveFailed')}
                  </SaveError>
                )}
                {pncTestMutation.isSuccess && (
                  <StatusMessage tone="success">{t('settings.pncTestSuccess')}</StatusMessage>
                )}
                {pncTestMutation.isError && <SaveError>{t('settings.pncTestFailed')}</SaveError>}
              </>
            )}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="reservation" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.reservation')}</CardTitle>
          </CardHeader>
          <CardContent>
            <SettingToggleRow
              label={t('settings.reservationEnabled')}
              description={t('settings.reservationEnabledDesc')}
              checked={reservationEnabled}
              onCheckedChange={
                canWriteSystem
                  ? () => {
                      setReservationEnabled(!reservationEnabled);
                      reservationMutation.mutate(!reservationEnabled);
                    }
                  : undefined
              }
              disabled={!canWriteSystem || reservationMutation.isPending}
            />
            <div className="mt-4">
              <ReservationSettings settings={settings} />
            </div>
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="support" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.support')}</CardTitle>
          </CardHeader>
          <CardContent>
            <SettingToggleRow
              label={t('settings.supportEnabled')}
              description={t('settings.supportEnabledDesc')}
              checked={supportEnabled}
              onCheckedChange={
                canWriteSystem
                  ? () => {
                      setSupportEnabled(!supportEnabled);
                      supportMutation.mutate(!supportEnabled);
                    }
                  : undefined
              }
              disabled={!canWriteSystem || supportMutation.isPending}
            />
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="station" className="mt-4 space-y-4">
        <StationUnitsSettings settings={settings} />
        <LocalControllerSettings settings={settings} />
        {/* The CA routes are off with the switch. */}
        {canReadLocalControllerCa && settings?.['localController.enabled'] === true && (
          <>
            <LocalControllerRootCaSettings />
            <LocalControllerCaSettings />
          </>
        )}
      </TabsContent>
      <TabsContent value="rfidCards" className="mt-4 space-y-4">
        <RfidSelfServiceSettings settings={settings} />
        <SessionsAtOnceSettings settings={settings} />
      </TabsContent>
      <TabsContent value="fleet" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.fleet')}</CardTitle>
          </CardHeader>
          <CardContent>
            <SettingToggleRow
              label={t('settings.fleetEnabled')}
              description={t('settings.fleetEnabledDesc')}
              checked={fleetEnabled}
              onCheckedChange={
                canWriteSystem
                  ? () => {
                      setFleetEnabled(!fleetEnabled);
                      fleetMutation.mutate(!fleetEnabled);
                    }
                  : undefined
              }
              disabled={!canWriteSystem || fleetMutation.isPending}
            />
            <SettingToggleRow
              rowClassName="mt-4"
              label={t('settings.fleetChargingEnabled')}
              description={t('settings.fleetChargingEnabledDesc')}
              offDescription={t('settings.fleetChargingEnabledOff')}
              checked={fleetChargingEnabled}
              onCheckedChange={
                canWriteSystem
                  ? () => {
                      setFleetChargingEnabled(!fleetChargingEnabled);
                      fleetChargingMutation.mutate(!fleetChargingEnabled);
                    }
                  : undefined
              }
              disabled={!canWriteSystem || fleetChargingMutation.isPending}
            />
            <div className="mt-4">
              <FleetCreditReservationSettings settings={settings} />
            </div>
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="depot-systems" className="mt-4">
        <BusDepotSystemsSettings settings={settings} />
      </TabsContent>
      <TabsContent value="autocharge" className="mt-4">
        <AutochargeSettings settings={settings} />
      </TabsContent>
      <TabsContent value="guest" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.guestCharging')}</CardTitle>
          </CardHeader>
          <CardContent>
            <SettingToggleRow
              label={t('settings.guestChargingEnabled')}
              description={t('settings.guestChargingEnabledDesc')}
              checked={guestChargingEnabled}
              onCheckedChange={
                canWriteSystem
                  ? () => {
                      setGuestChargingEnabled(!guestChargingEnabled);
                      guestChargingMutation.mutate(!guestChargingEnabled);
                    }
                  : undefined
              }
              disabled={!canWriteSystem || guestChargingMutation.isPending}
            />
            <div className="mt-4 space-y-4">
              <p className="text-sm text-muted-foreground">
                {t('settings.guestLimitsDescription')}
              </p>
              <div className="grid gap-4 sm:grid-cols-2 items-start">
                <NumberSettingField
                  settingKey="guest.startsPerIpPerHour"
                  id="guest-starts-per-ip"
                  label={t('settings.guestStartsPerIpPerHour')}
                  help={t('settings.guestStartsPerIpPerHourHelp')}
                  value={guestStartsPerIp}
                  onChange={setGuestStartsPerIp}
                  submitted={guestLimitsSubmitted}
                  disabled={!canWriteSystem}
                />
                <NumberSettingField
                  settingKey="guest.declinesPerIpPerHour"
                  id="guest-declines-per-ip"
                  label={t('settings.guestDeclinesPerIpPerHour')}
                  help={t('settings.guestDeclinesPerIpPerHourHelp')}
                  value={guestDeclinesPerIp}
                  onChange={setGuestDeclinesPerIp}
                  submitted={guestLimitsSubmitted}
                  disabled={!canWriteSystem}
                />
              </div>
              <SaveButton
                access={canWriteSystem}
                isPending={guestLimitsMutation.isPending}
                type="button"
                onClick={() => {
                  setGuestLimitsSubmitted(true);
                  guestLimitsMutation.reset();
                  if (
                    !numbersValid({
                      'guest.startsPerIpPerHour': guestStartsPerIp,
                      'guest.declinesPerIpPerHour': guestDeclinesPerIp,
                    })
                  ) {
                    return;
                  }
                  guestLimitsMutation.mutate(
                    { starts: Number(guestStartsPerIp), declines: Number(guestDeclinesPerIp) },
                    {
                      onSuccess: () => {
                        takeGuestLimitsLoad(guestLimits);
                      },
                    },
                  );
                }}
              />
              {guestLimitsMutation.isSuccess && <SavedMessage />}
              {guestLimitsMutation.isError && <SaveError error={guestLimitsMutation.error} />}
            </div>
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="idling" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.idleGracePeriod')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.idlingDescription')}</p>
            <NumberSettingForm
              settings={settings}
              canWrite={canWriteSystem}
              settingKey="idling.gracePeriodMinutes"
              id="idling-grace-period"
              label={t('settings.idleGracePeriodMinutes')}
              help={t('settings.idleGracePeriodHelp')}
              className="max-w-xs"
            />
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="session" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.sessionSettings')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.sessionDescription')}</p>
            <NumberSettingForm
              settings={settings}
              canWrite={canWriteSystem}
              settingKey="session.staleTimeoutHours"
              id="stale-session-timeout"
              label={t('settings.staleSessionTimeoutHours')}
              help={t('settings.staleSessionTimeoutHelp')}
              className="max-w-xs"
            />
            <NumberSettingForm
              settings={settings}
              canWrite={canWriteSystem}
              settingKey="session.evConnectionTimeoutSeconds"
              id="ev-connection-timeout"
              label={t('settings.evConnectionTimeoutSeconds')}
              help={t('settings.evConnectionTimeoutHelp')}
              className="max-w-xs"
            />
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="pricing" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.pricingSettings')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.pricingDescription')}</p>

            <SettingToggleRow
              label={t('settings.splitBilling')}
              description={t('settings.splitBillingDesc')}
              checked={splitBillingEnabled}
              onCheckedChange={() => {
                setSplitBillingEnabled(!splitBillingEnabled);
              }}
            />

            <SaveButton
              access={canWriteSystem}
              isPending={pricingSettingsMutation.isPending}
              type="button"
              onClick={() => {
                pricingSettingsMutation.mutate(
                  { splitBillingEnabled },
                  {
                    onSuccess: () => {
                      takePricingLoad(pricing);
                    },
                  },
                );
              }}
            />
            {pricingSettingsMutation.isSuccess && <SavedMessage />}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="messages" className="mt-4 space-y-6">
        <StationMessageSettings settings={settings} />
        <MaintenanceMessageSettings settings={settings} />
      </TabsContent>
      <TabsContent value="portalRegistration" className="mt-4">
        <PortalRegistrationSettings settings={settings} />
      </TabsContent>
      <TabsContent value="simProviders" className="mt-4">
        <SimProvidersSettings />
      </TabsContent>
      <TabsContent value="googleMaps" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.googleMaps')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.googleMapsDescription')}</p>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="grid gap-4">
                <FormField
                  id="google-maps-api-key"
                  label={t('settings.googleMapsApiKey')}
                  help={t('settings.googleMapsApiKeyHint')}
                >
                  <StoredSecretInput
                    id="google-maps-api-key"
                    value={googleMapsApiKey}
                    onChange={setGoogleMapsApiKey}
                    secret={mapsSecret}
                    removing={mapsRemoving}
                    onRemovingChange={setMapsRemoving}
                    canWrite={canWriteSystem}
                  />
                </FormField>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                  <NumberSettingField
                    settingKey="googleMaps.defaultLat"
                    id="google-maps-lat"
                    label={t('settings.googleMapsDefaultLat')}
                    value={googleMapsDefaultLat}
                    onChange={setGoogleMapsDefaultLat}
                    submitted={mapsSubmitted}
                    disabled={!canWriteSystem}
                  />
                  <NumberSettingField
                    settingKey="googleMaps.defaultLng"
                    id="google-maps-lng"
                    label={t('settings.googleMapsDefaultLng')}
                    value={googleMapsDefaultLng}
                    onChange={setGoogleMapsDefaultLng}
                    submitted={mapsSubmitted}
                    disabled={!canWriteSystem}
                  />
                </div>

                <NumberSettingField
                  settingKey="googleMaps.defaultZoom"
                  id="google-maps-zoom"
                  label={t('settings.googleMapsDefaultZoom')}
                  help={t('settings.googleMapsZoomHint')}
                  value={googleMapsDefaultZoom}
                  onChange={setGoogleMapsDefaultZoom}
                  submitted={mapsSubmitted}
                  disabled={!canWriteSystem}
                />
              </div>

              <GoogleMapPicker
                latitude={googleMapsDefaultLat}
                longitude={googleMapsDefaultLng}
                onLocationChange={(lat, lng) => {
                  setGoogleMapsDefaultLat(lat);
                  setGoogleMapsDefaultLng(lng);
                }}
              />
            </div>

            <SaveButton
              access={canWriteSystem}
              isPending={googleMapsMutation.isPending}
              type="button"
              onClick={() => {
                setMapsSubmitted(true);
                if (
                  !numbersValid({
                    'googleMaps.defaultLat': googleMapsDefaultLat,
                    'googleMaps.defaultLng': googleMapsDefaultLng,
                    'googleMaps.defaultZoom': googleMapsDefaultZoom,
                  })
                ) {
                  googleMapsMutation.reset();
                  return;
                }
                googleMapsMutation.mutate(
                  {
                    ...secretField(
                      'apiKey',
                      secretChange(googleMapsApiKey, mapsSecret, mapsRemoving, mapsTaken.apiKey),
                    ),
                    defaultLat: googleMapsDefaultLat,
                    defaultLng: googleMapsDefaultLng,
                    defaultZoom: googleMapsDefaultZoom,
                  },
                  {
                    onSuccess: () => {
                      takeMapsLoad({ ...maps, apiKey: '' });
                      setMapsRemoving(false);
                      setGoogleMapsApiKey('');
                    },
                  },
                );
              }}
            />
            {googleMapsMutation.isSuccess && <SavedMessage />}
            {googleMapsMutation.isError && <SaveError error={googleMapsMutation.error} />}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="storage" className="mt-4" keepMounted={storageVisited}>
        <StorageSettings settings={settings} />
      </TabsContent>
      <TabsContent value="ftp" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.ftpServer')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.ftpServerDescription')}</p>

            <div className="grid gap-4 sm:grid-cols-2 items-start">
              <FormField id="ftp-host" label={t('settings.ftpHost')}>
                <Input
                  id="ftp-host"
                  value={ftpHost}
                  onChange={(e) => {
                    setFtpHost(e.target.value);
                  }}
                />
              </FormField>

              <NumberSettingField
                settingKey="ftp.port"
                id="ftp-port"
                label={t('settings.ftpPort')}
                value={ftpPort}
                onChange={setFtpPort}
                submitted={ftpSubmitted}
                disabled={!canWriteSystem}
              />

              <FormField id="ftp-username" label={t('settings.ftpUsername')}>
                <Input
                  id="ftp-username"
                  value={ftpUsername}
                  onChange={(e) => {
                    setFtpUsername(e.target.value);
                  }}
                />
              </FormField>

              <FormField id="ftp-password" label={t('settings.ftpPassword')}>
                <StoredSecretInput
                  id="ftp-password"
                  value={ftpPassword}
                  onChange={setFtpPassword}
                  secret={ftpSecret}
                  removing={ftpRemoving}
                  onRemovingChange={setFtpRemoving}
                  canWrite={canWriteSystem}
                />
              </FormField>

              <FormField id="ftp-path" label={t('settings.ftpPath')} className="sm:col-span-2">
                <Input
                  id="ftp-path"
                  value={ftpPath}
                  onChange={(e) => {
                    setFtpPath(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <SaveButton
              access={canWriteSystem}
              isPending={ftpMutation.isPending}
              type="button"
              onClick={() => {
                setFtpSubmitted(true);
                if (!numbersValid({ 'ftp.port': ftpPort })) {
                  ftpMutation.reset();
                  return;
                }
                ftpMutation.mutate(
                  {
                    host: ftpHost,
                    port: ftpPort,
                    username: ftpUsername,
                    // Sent only when typed or removed, so a password another
                    // user rotated since this form loaded is not put back.
                    ...secretField(
                      'password',
                      secretChange(ftpPassword, ftpSecret, ftpRemoving, ftpTaken.password),
                    ),
                    path: ftpPath,
                  },
                  {
                    onSuccess: () => {
                      takeFtpLoad({ ...ftp, password: '' });
                      setFtpRemoving(false);
                      setFtpPassword('');
                    },
                  },
                );
              }}
            />
            {ftpMutation.isSuccess && <SavedMessage>{t('settings.ftpSaved')}</SavedMessage>}
            {ftpMutation.isError && <SaveError error={ftpMutation.error} />}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="sentry" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.sentry')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.sentryDescription')}</p>

            <SettingToggleRow
              label={t('settings.sentryEnabled')}
              checked={sentryEnabled}
              onCheckedChange={() => {
                setSentryEnabled(!sentryEnabled);
              }}
            />

            <div className="grid gap-4 max-w-md">
              <FormField
                id="sentry-dsn"
                label={t('settings.sentryDsn')}
                help={t('settings.sentryDsnHint')}
                error={
                  sentrySubmitted && !isSentryDsnValid(sentryDsn)
                    ? t('settings.sentryDsnInvalid')
                    : undefined
                }
              >
                <Input
                  id="sentry-dsn"
                  placeholder="https://examplePublicKey@o0.ingest.sentry.io/0"
                  value={sentryDsn}
                  onChange={(e) => {
                    setSentryDsn(e.target.value);
                  }}
                />
              </FormField>

              <FormField
                id="sentry-environment"
                label={t('settings.sentryEnvironment')}
                help={t('settings.sentryEnvironmentHint')}
              >
                <Input
                  id="sentry-environment"
                  placeholder="production"
                  value={sentryEnvironment}
                  onChange={(e) => {
                    setSentryEnvironment(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <SaveButton
              access={canWriteSystem}
              isPending={sentryMutation.isPending}
              type="button"
              onClick={() => {
                setSentrySubmitted(true);
                if (!isSentryDsnValid(sentryDsn)) {
                  sentryMutation.reset();
                  return;
                }
                sentryMutation.mutate(
                  {
                    enabled: sentryEnabled,
                    dsn: sentryDsn.trim(),
                    environment: sentryEnvironment.trim(),
                  },
                  {
                    onSuccess: () => {
                      takeSentryLoad(sentry);
                    },
                  },
                );
              }}
            />
            {sentryMutation.isSuccess && <SavedMessage />}
            {sentryMutation.isError && <SaveError error={sentryMutation.error} />}
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
}
