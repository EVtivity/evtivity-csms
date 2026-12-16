// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
import { DecimalInput } from '@/components/ui/decimal-input';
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
import { FleetCreditReservationSettings } from '@/components/settings/FleetCreditReservationSettings';
import { BusDepotSystemsSettings } from './BusDepotSystemsSettings';
import { SimProvidersSettings } from '@/components/settings/SimProvidersSettings';
import { OcppDataPlanSettings } from '@/components/settings/OcppDataPlanSettings';
import { StorageSettings, STORAGE_TAB_PARAM } from '@/components/settings/StorageSettings';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SavedMessage, StatusMessage } from '@/components/saved-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { StoredSecretInput } from './StoredSecretInput';
import { secretChange, secretField, settingSecret } from './stored-secret';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';

// A bus depot system opened in place belongs to its sub tab; another sub tab drops it.
const SUB_TAB_CLEARS = ['depotSystem', 'depotTab', STORAGE_TAB_PARAM];

const OFFLINE_COMMAND_TTL_HOURS_MIN = 1;
const OFFLINE_COMMAND_TTL_HOURS_MAX = 8760;

/** Whole hours within the range the API accepts, else null. */
function parseOfflineCommandTtlHours(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const hours = Number(text);
  return hours >= OFFLINE_COMMAND_TTL_HOURS_MIN && hours <= OFFLINE_COMMAND_TTL_HOURS_MAX
    ? hours
    : null;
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

  const str = (key: string): string => {
    const v = settings?.[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const hostList = (v: unknown): string =>
    Array.isArray(v) ? v.filter((h) => typeof h === 'string').join('\n') : '';
  const numberText = (key: string, fallback: string): string => {
    const v = settings?.[key];
    return v != null ? Number(v).toString() : fallback;
  };
  const textOr = (key: string, fallback: string): string => {
    const v = settings?.[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : fallback;
  };

  // Each card holds the stored values until it is edited: a settings reload
  // (another card's save, window focus) replaces a card only while it is clean.

  // FTP state
  const [ftp, setFtp, takeFtpLoad, ftpTaken] = useLoadedValues({
    host: str('ftp.host'),
    port: str('ftp.port'),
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

  const storedGuestStarts = settings?.['guest.startsPerIpPerHour'];
  const storedGuestDeclines = settings?.['guest.declinesPerIpPerHour'];
  const [guestLimits, setGuestLimits, takeGuestLimitsLoad] = useLoadedValues({
    starts: typeof storedGuestStarts === 'number' ? String(storedGuestStarts) : '30',
    declines: typeof storedGuestDeclines === 'number' ? String(storedGuestDeclines) : '5',
  });
  const { starts: guestStartsPerIp, declines: guestDeclinesPerIp } = guestLimits;
  const setGuestStartsPerIp = field(setGuestLimits, 'starts');
  const setGuestDeclinesPerIp = field(setGuestLimits, 'declines');

  // Idling and session
  const [idling, setIdling, takeIdlingLoad] = useLoadedValues({
    gracePeriod: numberText('idling.gracePeriodMinutes', '30'),
  });
  const idlingGracePeriod = idling.gracePeriod;
  const setIdlingGracePeriod = field(setIdling, 'gracePeriod');
  const [staleSession, setStaleSession, takeStaleSessionLoad] = useLoadedValues({
    hours: numberText('session.staleTimeoutHours', '24'),
  });
  const staleSessionTimeout = staleSession.hours;
  const setStaleSessionTimeout = field(setStaleSession, 'hours');
  const [evConnection, setEvConnection, takeEvConnectionLoad] = useLoadedValues({
    seconds: numberText('session.evConnectionTimeoutSeconds', '180'),
  });
  const evConnectionTimeout = evConnection.seconds;
  const setEvConnectionTimeout = field(setEvConnection, 'seconds');

  // Pricing: on unless stored as false, as the server reads it (isSplitBillingEnabled).
  const [pricing, setPricing, takePricingLoad] = useLoadedValues({
    splitBilling: settings?.['pricing.splitBillingEnabled'] !== false,
  });
  const splitBillingEnabled = pricing.splitBilling;
  const setSplitBillingEnabled = field(setPricing, 'splitBilling');

  // Google Maps
  const mapsSecret = settingSecret(settings, 'googleMaps.apiKeyEnc');
  const [mapsRemoving, setMapsRemoving] = useState(false);
  const [maps, setMaps, takeMapsLoad, mapsTaken] = useLoadedValues({
    apiKey: '',
    lat: textOr('googleMaps.defaultLat', '39.8283'),
    lng: textOr('googleMaps.defaultLng', '-98.5795'),
    zoom: textOr('googleMaps.defaultZoom', '4'),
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
  const [sentry, setSentry, takeSentryLoad] = useLoadedValues({
    enabled: settings?.['sentry.enabled'] === true,
    dsn: typeof storedSentryDsn === 'string' ? storedSentryDsn : '',
    environment: typeof storedSentryEnv === 'string' ? storedSentryEnv : 'production',
  });
  const { enabled: sentryEnabled, dsn: sentryDsn, environment: sentryEnvironment } = sentry;
  const setSentryEnabled = field(setSentry, 'enabled');
  const setSentryDsn = field(setSentry, 'dsn');
  const setSentryEnvironment = field(setSentry, 'environment');

  // OCPP defaults
  const [ocppDefaults, setOcppDefaults, takeOcppDefaultsLoad] = useLoadedValues({
    connectionTimeout: numberText('ocpp.connectionTimeout', '120'),
    resetRetries: numberText('ocpp.resetRetries', '3'),
    offlineCommandTtlHours: numberText('ocpp.offlineCommandTtlHours', '24'),
    approvalRequired: settings?.['ocpp.registrationPolicy'] !== 'open',
  });
  const {
    connectionTimeout: ocppConnectionTimeout,
    resetRetries: ocppResetRetries,
    offlineCommandTtlHours: ocppOfflineCommandTtlHours,
    approvalRequired: ocppApprovalRequired,
  } = ocppDefaults;
  const setOcppConnectionTimeout = field(setOcppDefaults, 'connectionTimeout');
  const setOcppResetRetries = field(setOcppDefaults, 'resetRetries');
  const setOcppOfflineCommandTtlHours = field(setOcppDefaults, 'offlineCommandTtlHours');
  const setOcppApprovalRequired = field(setOcppDefaults, 'approvalRequired');
  const [ocppDefaultsSubmitted, setOcppDefaultsSubmitted] = useState(false);
  const ocppOfflineTtlInvalid =
    ocppDefaultsSubmitted && parseOfflineCommandTtlHours(ocppOfflineCommandTtlHours) == null;

  // PnC
  const { data: pncSettings } = useQuery({
    queryKey: ['pnc-settings'],
    queryFn: () => api.get<Record<string, unknown>>('/v1/pnc/settings'),
  });

  const pncEnabled = pncSettings != null && pncSettings['pnc.enabled'] === true;
  const pncStr = (key: string): string => {
    const v = pncSettings?.[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const [pnc, setPnc, takePncLoad] = useLoadedValues({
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

  // Mutations
  const ftpMutation = useMutation({
    mutationFn: (vals: {
      host: string;
      port: string;
      username: string;
      password?: string;
      path: string;
    }) =>
      Promise.all([
        api.put('/v1/settings/ftp.host', { value: vals.host }),
        api.put('/v1/settings/ftp.port', { value: Number(vals.port) }),
        api.put('/v1/settings/ftp.username', { value: vals.username }),
        ...(vals.password !== undefined
          ? [api.put('/v1/settings/ftp.passwordEnc', { value: vals.password })]
          : []),
        api.put('/v1/settings/ftp.path', { value: vals.path }),
      ]),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const roamingMutation = useMutation({
    mutationFn: (enabled: boolean) => api.put('/v1/settings/roaming.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const reservationMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      api.put('/v1/settings/reservation.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const supportMutation = useMutation({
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
    mutationFn: (enabled: boolean) => api.put('/v1/settings/guest.enabled', { value: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const ocppDefaultsMutation = useMutation({
    mutationFn: (vals: {
      connectionTimeout: number;
      resetRetries: number;
      offlineCommandTtlHours: number;
      approvalRequired: boolean;
    }) =>
      Promise.all([
        api.put('/v1/settings/ocpp.connectionTimeout', { value: vals.connectionTimeout }),
        api.put('/v1/settings/ocpp.resetRetries', { value: vals.resetRetries }),
        api.put('/v1/settings/ocpp.offlineCommandTtlHours', {
          value: vals.offlineCommandTtlHours,
        }),
        api.put('/v1/settings/ocpp.registrationPolicy', {
          value: vals.approvalRequired ? 'approval-required' : 'open',
        }),
      ]),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const guestLimitsMutation = useMutation({
    mutationFn: async (limits: { starts: number; declines: number }) => {
      await api.put('/v1/settings/guest.startsPerIpPerHour', { value: limits.starts });
      await api.put('/v1/settings/guest.declinesPerIpPerHour', { value: limits.declines });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const idlingGracePeriodMutation = useMutation({
    mutationFn: (minutes: number) =>
      api.put('/v1/settings/idling.gracePeriodMinutes', { value: minutes }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const staleSessionTimeoutMutation = useMutation({
    mutationFn: (hours: number) =>
      api.put('/v1/settings/session.staleTimeoutHours', { value: hours }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const evConnectionTimeoutMutation = useMutation({
    mutationFn: (seconds: number) =>
      api.put('/v1/settings/session.evConnectionTimeoutSeconds', { value: seconds }),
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
      Promise.all([
        ...(vals.apiKey !== undefined
          ? [api.put('/v1/settings/googleMaps.apiKeyEnc', { value: vals.apiKey })]
          : []),
        api.put('/v1/settings/googleMaps.defaultLat', { value: vals.defaultLat }),
        api.put('/v1/settings/googleMaps.defaultLng', { value: vals.defaultLng }),
        api.put('/v1/settings/googleMaps.defaultZoom', { value: vals.defaultZoom }),
      ]),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const sentryMutation = useMutation({
    mutationFn: (vals: { enabled: boolean; dsn: string; environment: string }) =>
      Promise.all([
        api.put('/v1/settings/sentry.enabled', { value: vals.enabled }),
        api.put('/v1/settings/sentry.dsn', { value: vals.dsn }),
        api.put('/v1/settings/sentry.environment', { value: vals.environment }),
      ]),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const pncToggleMutation = useMutation({
    mutationFn: (enabled: boolean) => api.put('/v1/pnc/settings', { enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-settings'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const pncSaveMutation = useMutation({
    mutationFn: (vals: {
      provider: string;
      hubjectBaseUrl: string;
      hubjectClientId: string;
      hubjectClientSecret?: string;
      hubjectTokenUrl: string;
      expirationWarningDays: number;
      expirationCriticalDays: number;
      ocspAllowedPrivateHosts: string[];
      localEmaidCountry?: string;
      localEmaidProviderId?: string;
    }) => api.put('/v1/pnc/settings', vals),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pnc-settings'] });
    },
  });

  const pncTestMutation = useMutation({
    mutationFn: () => api.post('/v1/pnc/settings/test-provider', {}),
  });

  const pricingSettingsMutation = useMutation({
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
              <FormField
                id="ocpp-connection-timeout"
                label={t('settings.ocppConnectionTimeout')}
                help={t('settings.ocppConnectionTimeoutHelp')}
              >
                <Input
                  id="ocpp-connection-timeout"
                  type="number"
                  min={1}
                  step={1}
                  value={ocppConnectionTimeout}
                  onChange={(e) => {
                    setOcppConnectionTimeout(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="ocpp-reset-retries"
                label={t('settings.ocppResetRetries')}
                help={t('settings.ocppResetRetriesHelp')}
              >
                <Input
                  id="ocpp-reset-retries"
                  type="number"
                  min={0}
                  step={1}
                  value={ocppResetRetries}
                  onChange={(e) => {
                    setOcppResetRetries(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="ocpp-offline-command-ttl"
                label={t('settings.ocppOfflineCommandTtl')}
                help={t('settings.ocppOfflineCommandTtlHelp')}
                error={
                  ocppOfflineTtlInvalid
                    ? t('settings.ocppOfflineCommandTtlRange', {
                        min: OFFLINE_COMMAND_TTL_HOURS_MIN,
                        max: OFFLINE_COMMAND_TTL_HOURS_MAX,
                      })
                    : undefined
                }
              >
                <Input
                  id="ocpp-offline-command-ttl"
                  type="number"
                  min={OFFLINE_COMMAND_TTL_HOURS_MIN}
                  max={OFFLINE_COMMAND_TTL_HOURS_MAX}
                  step={1}
                  value={ocppOfflineCommandTtlHours}
                  onChange={(e) => {
                    setOcppOfflineCommandTtlHours(e.target.value);
                  }}
                />
              </FormField>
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
            const ct = parseInt(ocppConnectionTimeout, 10);
            const rr = parseInt(ocppResetRetries, 10);
            const ttl = parseOfflineCommandTtlHours(ocppOfflineCommandTtlHours);
            if (!isNaN(ct) && !isNaN(rr) && ttl != null) {
              ocppDefaultsMutation.mutate(
                {
                  connectionTimeout: ct,
                  resetRetries: rr,
                  offlineCommandTtlHours: ttl,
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

                  <FormField id="pnc-warning-days" label={t('settings.pncExpirationWarningDays')}>
                    <Input
                      id="pnc-warning-days"
                      type="number"
                      min={1}
                      max={365}
                      value={pncWarningDays}
                      onChange={(e) => {
                        setPncWarningDays(e.target.value);
                      }}
                    />
                  </FormField>

                  <FormField id="pnc-critical-days" label={t('settings.pncExpirationCriticalDays')}>
                    <Input
                      id="pnc-critical-days"
                      type="number"
                      min={1}
                      max={90}
                      value={pncCriticalDays}
                      onChange={(e) => {
                        setPncCriticalDays(e.target.value);
                      }}
                    />
                  </FormField>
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
                      pncSaveMutation.mutate(
                        {
                          provider: pncProvider,
                          hubjectBaseUrl: pncHubjectBaseUrl,
                          hubjectClientId: pncHubjectClientId,
                          // Sent only when typed: the GET never returns the
                          // stored secret (case 759), and an empty field keeps it.
                          ...(pncHubjectClientSecret.trim() !== ''
                            ? { hubjectClientSecret: pncHubjectClientSecret.trim() }
                            : {}),
                          hubjectTokenUrl: pncHubjectTokenUrl,
                          expirationWarningDays: Number(pncWarningDays),
                          expirationCriticalDays: Number(pncCriticalDays),
                          ocspAllowedPrivateHosts: pncOcspAllowedHosts
                            .split(/[\s,]+/)
                            .map((h) => h.trim())
                            .filter((h) => h !== ''),
                          ...(pncProvider === 'local'
                            ? {
                                localEmaidCountry: pncEmaidCountry,
                                localEmaidProviderId: pncEmaidProviderId,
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
                {pncSaveMutation.isError && <SaveError>{t('settings.pncSaveFailed')}</SaveError>}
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
        {/* The CA routes are off with the switch (CSMS review I1). */}
        {canReadLocalControllerCa && settings?.['localController.enabled'] === true && (
          <LocalControllerCaSettings />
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
                <FormField
                  id="guest-starts-per-ip"
                  label={t('settings.guestStartsPerIpPerHour')}
                  help={t('settings.guestStartsPerIpPerHourHelp')}
                >
                  <Input
                    id="guest-starts-per-ip"
                    type="number"
                    min={0}
                    max={10000}
                    step={1}
                    value={guestStartsPerIp}
                    onChange={(e) => {
                      setGuestStartsPerIp(e.target.value);
                    }}
                  />
                </FormField>
                <FormField
                  id="guest-declines-per-ip"
                  label={t('settings.guestDeclinesPerIpPerHour')}
                  help={t('settings.guestDeclinesPerIpPerHourHelp')}
                >
                  <Input
                    id="guest-declines-per-ip"
                    type="number"
                    min={0}
                    max={10000}
                    step={1}
                    value={guestDeclinesPerIp}
                    onChange={(e) => {
                      setGuestDeclinesPerIp(e.target.value);
                    }}
                  />
                </FormField>
              </div>
              <SaveButton
                access={canWriteSystem}
                isPending={guestLimitsMutation.isPending}
                type="button"
                onClick={() => {
                  const starts = Number(guestStartsPerIp);
                  const declines = Number(guestDeclinesPerIp);
                  const valid = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 10000;
                  if (valid(starts) && valid(declines)) {
                    guestLimitsMutation.mutate(
                      { starts, declines },
                      {
                        onSuccess: () => {
                          takeGuestLimitsLoad(guestLimits);
                        },
                      },
                    );
                  }
                }}
              />
              {guestLimitsMutation.isSuccess && <SavedMessage />}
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
            <FormField
              id="idling-grace-period"
              label={t('settings.idleGracePeriodMinutes')}
              help={t('settings.idleGracePeriodHelp')}
              className="grid justify-end max-w-xs"
            >
              <Input
                id="idling-grace-period"
                type="number"
                min={0}
                step={1}
                value={idlingGracePeriod}
                onChange={(e) => {
                  setIdlingGracePeriod(e.target.value);
                }}
              />
            </FormField>
            <SaveButton
              access={canWriteSystem}
              isPending={idlingGracePeriodMutation.isPending}
              type="button"
              onClick={() => {
                const minutes = parseInt(idlingGracePeriod, 10);
                if (!isNaN(minutes) && minutes >= 0) {
                  idlingGracePeriodMutation.mutate(minutes, {
                    onSuccess: () => {
                      takeIdlingLoad(idling);
                    },
                  });
                }
              }}
            />
            {idlingGracePeriodMutation.isSuccess && <SavedMessage />}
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
            <FormField
              id="stale-session-timeout"
              label={t('settings.staleSessionTimeoutHours')}
              help={t('settings.staleSessionTimeoutHelp')}
              className="max-w-xs"
            >
              <Input
                id="stale-session-timeout"
                type="number"
                min={0}
                step={1}
                value={staleSessionTimeout}
                onChange={(e) => {
                  setStaleSessionTimeout(e.target.value);
                }}
              />
            </FormField>
            <SaveButton
              access={canWriteSystem}
              isPending={staleSessionTimeoutMutation.isPending}
              type="button"
              onClick={() => {
                const hours = parseInt(staleSessionTimeout, 10);
                if (!isNaN(hours) && hours >= 0) {
                  staleSessionTimeoutMutation.mutate(hours, {
                    onSuccess: () => {
                      takeStaleSessionLoad(staleSession);
                    },
                  });
                }
              }}
            />
            {staleSessionTimeoutMutation.isSuccess && <SavedMessage />}
            <FormField
              id="ev-connection-timeout"
              label={t('settings.evConnectionTimeoutSeconds')}
              help={t('settings.evConnectionTimeoutHelp')}
              className="max-w-xs"
            >
              <Input
                id="ev-connection-timeout"
                type="number"
                min={1}
                step={1}
                value={evConnectionTimeout}
                onChange={(e) => {
                  setEvConnectionTimeout(e.target.value);
                }}
              />
            </FormField>
            <SaveButton
              access={canWriteSystem}
              isPending={evConnectionTimeoutMutation.isPending}
              type="button"
              onClick={() => {
                const seconds = parseInt(evConnectionTimeout, 10);
                if (!isNaN(seconds) && seconds >= 1) {
                  evConnectionTimeoutMutation.mutate(seconds, {
                    onSuccess: () => {
                      takeEvConnectionLoad(evConnection);
                    },
                  });
                }
              }}
            />
            {evConnectionTimeoutMutation.isSuccess && <SavedMessage />}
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
                  <FormField id="google-maps-lat" label={t('settings.googleMapsDefaultLat')}>
                    <DecimalInput
                      id="google-maps-lat"
                      placeholder="39.8283"
                      value={googleMapsDefaultLat}
                      onChange={setGoogleMapsDefaultLat}
                      allowNegative
                    />
                  </FormField>
                  <FormField id="google-maps-lng" label={t('settings.googleMapsDefaultLng')}>
                    <DecimalInput
                      id="google-maps-lng"
                      placeholder="-98.5795"
                      value={googleMapsDefaultLng}
                      onChange={setGoogleMapsDefaultLng}
                      allowNegative
                    />
                  </FormField>
                </div>

                <FormField
                  id="google-maps-zoom"
                  label={t('settings.googleMapsDefaultZoom')}
                  help={t('settings.googleMapsZoomHint')}
                >
                  <Input
                    id="google-maps-zoom"
                    type="number"
                    min={1}
                    max={20}
                    placeholder="4"
                    value={googleMapsDefaultZoom}
                    onChange={(e) => {
                      setGoogleMapsDefaultZoom(e.target.value);
                    }}
                  />
                </FormField>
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
            {googleMapsMutation.isError && (
              <SaveError>{t('settings.googleMapsSaveFailed')}</SaveError>
            )}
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

              <FormField id="ftp-port" label={t('settings.ftpPort')}>
                <Input
                  id="ftp-port"
                  type="number"
                  value={ftpPort}
                  onChange={(e) => {
                    setFtpPort(e.target.value);
                  }}
                />
              </FormField>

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
            {ftpMutation.isError && <SaveError>{t('settings.ftpSaveFailed')}</SaveError>}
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
            {sentryMutation.isError && <SaveError>{t('settings.sentrySaveFailed')}</SaveError>}
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
}
