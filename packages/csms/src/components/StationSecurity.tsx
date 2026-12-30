// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Info, RotateCcw } from 'lucide-react';
import { CancelButton } from '@/components/cancel-button';
import { EntityLink } from '@/components/entity-link';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { PasswordInput } from '@/components/ui/password-input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/components/ui/toast';
import { SecurityProfileBadge } from '@/components/SecurityProfileBadge';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  ExpandedTableRow,
} from '@/components/ui/table';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { InstallCertificateDialog } from '@/components/charger-certificates/InstallCertificateDialog';
import { useStationCertificate } from '@/components/charger-certificates/station-certificate';
import { JsonDetailBlock, JsonPreviewToggle } from '@/components/ExpandableJson';
import { ApiError, api, getApiErrorCode } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { zonedInputToIso } from '@evtivity/lib/timezone';
import { formatDateTime } from '@/lib/timezone';
import { SECURITY_SEVERITIES } from '@evtivity/lib/security-severity';
import {
  CONNECTION_EVENTS,
  resolveSecurityEvent,
  securityEventLabel,
  securityEventOptions,
} from '@/lib/security-event-labels';
import { SeverityBadge } from '@/components/severity-badge';
import { getErrorMessage } from '@/lib/error-message';
import {
  generateStationPassword,
  stationPasswordRules,
  validateStationPassword,
} from '@evtivity/lib/station-password';
import {
  OCPP201_NETWORK_INTERFACES,
  type Ocpp201NetworkInterface,
} from '@evtivity/lib/ocpp-version';
import { SECURITY_PROFILE_PERMISSION } from '@evtivity/lib/ocpp-command-permissions';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { InfoNote } from '@/components/ui/info-note';
import { useListPage } from '@/hooks/use-list-page';

/** The reasons the OCPP server logs for a wrong password (`authenticate.ts`). */
const PASSWORD_REFUSED_REASONS: ReadonlySet<string> = new Set([
  'Invalid password',
  'Too many failed password attempts',
]);

/** The change of the profile failed after the station had taken over its new password. */
function tookNewPassword(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const { details } = (err.body ?? {}) as { details?: { passwordChanged?: unknown } };
  return details?.passwordChanged != null;
}

interface ProfileChangeBody {
  securityProfile: number;
  password?: string;
  ocppInterface?: Ocpp201NetworkInterface;
  /** The operator knows that a charger that still switches to its certificate is shut out. */
  confirmMayStillSwitch?: boolean;
  /** The operator knows that the charger behind its Local Controller has a certificate. */
  confirmCertificateUnknown?: boolean;
}

/** What a change needs the operator to confirm, by the code of the refusal. */
const CONFIRMATIONS = {
  CHARGER_MAY_STILL_SWITCH: {
    title: 'chargerCertificates.profile3.confirmTitle',
    text: 'chargerCertificates.profile3.confirm',
    confirmed: { confirmMayStillSwitch: true },
  },
  STATION_CERTIFICATE_UNKNOWN: {
    title: 'chargerCertificates.profile3.unknownTitle',
    text: 'chargerCertificates.profile3.unknown',
    confirmed: { confirmCertificateUnknown: true },
  },
} as const;

interface StationSecurityProps {
  stationId: string;
  stationDbId: string;
  securityProfile: number;
  pendingSecurityProfile: number | null;
  hasPassword: boolean;
  /** Whether the station can sign in with a certificate of its own. */
  certificateSignIn: 'yes' | 'no' | 'unknown';
  /** The CSMS accepts the old and a new password. */
  offeredPassword: { since: string; restartNeeded: boolean } | null;
  isOnline: boolean;
  timezone: string;
  ocppProtocol: string | null;
}

interface SecurityLog {
  id: string;
  source: 'connection' | 'security';
  event: string;
  severity: string | null;
  remoteAddress: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

const PROFILE_LABELS = ['stations.sp0', 'stations.sp1', 'stations.sp2', 'stations.sp3'] as const;

function getProfileDescLabel(
  profile: number,
  is16: boolean,
):
  | 'stations.sp0Desc'
  | 'stations.sp1Desc'
  | 'stations.sp2Desc'
  | 'stations.sp3Desc'
  | 'stations.sp16_0Desc'
  | 'stations.sp16_1Desc'
  | 'stations.sp16_2Desc' {
  if (is16 && profile < 3) {
    if (profile === 0) return 'stations.sp16_0Desc';
    if (profile === 2) return 'stations.sp16_2Desc';
    return 'stations.sp16_1Desc';
  }
  if (profile === 0) return 'stations.sp0Desc';
  if (profile === 2) return 'stations.sp2Desc';
  if (profile === 3) return 'stations.sp3Desc';
  return 'stations.sp1Desc';
}

export function StationSecurity({
  stationId,
  stationDbId,
  securityProfile,
  pendingSecurityProfile,
  hasPassword,
  certificateSignIn,
  offeredPassword,
  isOnline,
  timezone,
  ocppProtocol,
}: StationSecurityProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const is16 = ocppProtocol === 'ocpp1.6';
  const passwordRules = stationPasswordRules(is16 ? 'ocpp1.6' : 'ocpp2.1');
  const queryClient = useQueryClient();
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [passwordConfirmOpen, setPasswordConfirmOpen] = useState(false);
  const [oldOnlyOpen, setOldOnlyOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pendingProfile, setPendingProfile] = useState<number | null>(null);
  const [profileConfirmOpen, setProfileConfirmOpen] = useState(false);
  const [profilePassword, setProfilePassword] = useState('');
  const [profilePasswordConfirm, setProfilePasswordConfirm] = useState('');
  const [installOpen, setInstallOpen] = useState(false);
  /** A change the API refused until the operator confirms it. */
  const [unconfirmed, setUnconfirmed] = useState<{
    data: ProfileChangeBody;
    code: keyof typeof CONFIRMATIONS;
  } | null>(null);
  const { data: certificate } = useStationCertificate(stationDbId);
  const canInstall = useHasPermission('certificates:write');
  // Without it the station has no Certificates tab.
  const canReadCertificates = useHasPermission('certificates:read');
  const [networkInterface, setNetworkInterface] = useState<Ocpp201NetworkInterface>('Wired0');
  const {
    page: logsPage,
    setPage: setLogsPage,
    pageSize: logsLimit,
    pageCount: logsPageCount,
  } = useListPage();
  const [logsSource, setLogsSource] = useState<'' | 'connection' | 'security'>('');
  const [logsEvent, setLogsEvent] = useState('');
  const [logsSeverity, setLogsSeverity] = useState('');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [logsFrom, setLogsFrom] = useState('');
  const [logsTo, setLogsTo] = useState('');
  const [hasSubmittedPassword, setHasSubmittedPassword] = useState(false);
  const [hasSubmittedProfilePassword, setHasSubmittedProfilePassword] = useState(false);
  // OCPP security event rows need securityEvents:read; without it the API
  // returns the connection rows only, so the source and severity filters hide.
  const canReadSecurityEvents = useHasPermission('securityEvents:read');
  // The API filters by the exact stored name, so the filter text (a label or a
  // name) resolves to it here. The rows already loaded add the vendor names.
  const loggedEvents = queryClient
    .getQueriesData<{ data: SecurityLog[] }>({
      queryKey: ['stations', stationDbId, 'security-logs'],
    })
    .flatMap(([, page]) => page?.data ?? [])
    .filter((log) => log.source === 'security')
    .map((log) => log.event);
  const eventOptions = securityEventOptions(
    t,
    ocppProtocol,
    { connection: logsSource !== 'security', security: canReadSecurityEvents },
    loggedEvents,
  );
  const eventFilter = resolveSecurityEvent(eventOptions, logsEvent);

  const {
    data: logsResponse,
    isLoading: logsLoading,
    isLoadingError: logsError,
    refetch: refetchLogs,
  } = useQuery({
    queryKey: [
      'stations',
      stationDbId,
      'security-logs',
      logsPage,
      logsLimit,
      logsSource,
      eventFilter,
      logsSeverity,
      logsFrom,
      logsTo,
    ],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(logsPage),
        limit: String(logsLimit),
      });
      if (logsSource !== '') params.set('source', logsSource);
      if (eventFilter !== '') params.set('event', eventFilter);
      if (logsSeverity !== '') params.set('severity', logsSeverity);
      if (logsFrom !== '') params.set('from', zonedInputToIso(logsFrom, timezone));
      if (logsTo !== '') params.set('to', zonedInputToIso(logsTo, timezone));
      return api.get<{ data: SecurityLog[]; total: number }>(
        `/v1/stations/${stationDbId}/security-logs?${params.toString()}`,
      );
    },
  });

  // The newest connection event of an offline station: a wrong password explains why it stays away.
  const { data: lastConnection } = useQuery({
    queryKey: ['stations', stationDbId, 'security-logs', 'last-connection'],
    queryFn: () =>
      api.get<{ data: SecurityLog[] }>(
        `/v1/stations/${stationDbId}/security-logs?source=connection&limit=1`,
      ),
    enabled: hasPassword && !isOnline,
  });
  const lastEvent = lastConnection?.data[0];
  const passwordRefused =
    hasPassword &&
    !isOnline &&
    lastEvent?.event === 'auth_failed' &&
    PASSWORD_REFUSED_REASONS.has(String(lastEvent.metadata?.['reason']));

  /** What became of a new password the station did not take: the CSMS keeps the old one. */
  function passwordErrorText(err: unknown): string {
    const code = getApiErrorCode(err);
    if (code === 'STATION_SECURITY_CHANGE_REJECTED') return t('stations.passwordRejected');
    if (code === 'STATION_TIMEOUT') return t('stations.passwordNoAnswer');
    if (code === 'STATION_CHANGE_UNCONFIRMED') return t('stations.passwordUnconfirmed');
    return `${getErrorMessage(err, t)} ${t('stations.passwordUnchanged')}`;
  }

  const updateProfileMutation = useMutation({
    mutationFn: (data: ProfileChangeBody) =>
      api.patch<{ pendingSecurityProfile: number | null }>(`/v1/stations/${stationDbId}`, data),
    onError: (err, data) => {
      const code = getApiErrorCode(err);
      if (code === 'CHARGER_MAY_STILL_SWITCH' || code === 'STATION_CERTIFICATE_UNKNOWN') {
        setProfileConfirmOpen(false);
        setUnconfirmed({ data, code });
        return;
      }
      // It may have stored a part: the page shows what the CSMS accepts now.
      void queryClient.invalidateQueries({ queryKey: ['stations', stationDbId] });
      // The form shows the error of a new profile; Cancel upgrade has no form.
      if (data.securityProfile !== securityProfile) return;
      toast({
        title: t('stations.securityChangeFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
    onSuccess: (station) => {
      setUnconfirmed(null);
      toast({
        title:
          station.pendingSecurityProfile != null
            ? t('stations.profileUpgradeSent', { profile: station.pendingSecurityProfile })
            : t('stations.profileSaved'),
        variant: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      setPendingProfile(null);
      setProfileConfirmOpen(false);
      setProfilePassword('');
      setProfilePasswordConfirm('');
      setHasSubmittedProfilePassword(false);
      setNetworkInterface('Wired0');
    },
  });

  const setPasswordMutation = useMutation({
    mutationFn: (pw: string) =>
      api.post<{ appliedTo: 'station' | 'stored'; restartNeeded: boolean }>(
        `/v1/stations/${stationDbId}/credentials`,
        { password: pw },
      ),
    onSuccess: (result) => {
      toast({
        title: result.restartNeeded
          ? t('stations.passwordAfterRestart')
          : result.appliedTo === 'station'
            ? t('stations.passwordAccepted')
            : t('stations.passwordStored'),
        variant: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      setPasswordConfirmOpen(false);
      setShowPasswordForm(false);
      setPassword('');
      setConfirmPassword('');
      setHasSubmittedPassword(false);
    },
  });

  const oldPasswordOnlyMutation = useMutation({
    mutationFn: () => api.delete(`/v1/stations/${stationDbId}/unconfirmed-passwords`),
    onSuccess: () => {
      toast({ title: t('stations.oldPasswordOnlyDone'), variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      setPasswordMutation.reset();
    },
    onError: (err) => {
      toast({
        title: t('stations.securityChangeFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  function generatePassword(): string {
    return generateStationPassword();
  }

  function passwordRuleError(pw: string): string | undefined {
    if (pw.trim() === '') return t('validation.required');
    const error = validateStationPassword(pw, is16 ? 'ocpp1.6' : 'ocpp2.1');
    if (error === 'tooShort') return t('validation.minLength', { min: passwordRules.min });
    if (error === 'tooLong') return t('validation.maxLength', { max: passwordRules.max });
    if (error === 'invalidCharacters') return t('stations.passwordInvalidCharacters');
    return undefined;
  }

  function handleRotateCredentials(): void {
    const generated = generatePassword();
    setPassword(generated);
    setConfirmPassword(generated);
    setShowPasswordForm(true);
  }

  // A connected charger without a certificate gets one; with one it changes directly.
  const hasCertificate =
    certificateSignIn === 'yes' && certificate?.device.mayStillSwitchUntil == null;
  const installs = certificate != null && isOnline && canInstall && !hasCertificate;
  const profile3Problem =
    installs && securityProfile < 3 && pendingSecurityProfile == null ? certificate.problem : null;
  // Without a certificate the CSMS accepts, security profile 3 shuts the charger out (the API refuses it).
  // Behind a Local Controller it may have one the CSMS does not know: the API asks then.
  const lacksCertificate = certificateSignIn === 'no' && !installs && securityProfile < 3;
  const byHand = !installs || (certificateSignIn === 'unknown' && profile3Problem != null);

  function handleProfileSelect(newProfile: number): void {
    if (newProfile === securityProfile) {
      resetPendingProfile();
      return;
    }
    setShowPasswordForm(false);
    // Security profile 3 comes with the certificate: its installation changes the profile itself.
    if (newProfile === 3 && !byHand) setInstallOpen(true);
    else setPendingProfile(newProfile);
  }

  function handleProfileConfirm(): void {
    if (pendingProfile == null) return;
    const data: ProfileChangeBody = {
      securityProfile: pendingProfile,
    };
    if (profilePassword.length >= 8) {
      data.password = profilePassword;
    }
    if (needsNetworkInterface) {
      data.ocppInterface = networkInterface;
    }
    updateProfileMutation.mutate(data);
  }

  function handleProfileSave(): void {
    if (isOnline) {
      setProfileConfirmOpen(true);
    } else {
      handleProfileConfirm();
    }
  }

  function resetPendingProfile(): void {
    updateProfileMutation.reset();
    setPendingProfile(null);
    setProfileConfirmOpen(false);
    setProfilePassword('');
    setProfilePasswordConfirm('');
    setHasSubmittedProfilePassword(false);
    setNetworkInterface('Wired0');
  }

  function resetPasswordForm(): void {
    setPasswordMutation.reset();
    setShowPasswordForm(false);
    setPassword('');
    setConfirmPassword('');
    setHasSubmittedPassword(false);
  }

  function getPasswordErrors(): Record<string, string> {
    const errs: Record<string, string> = {};
    const passwordError = passwordRuleError(password);
    if (passwordError != null) errs.password = passwordError;
    if (confirmPassword.trim() === '') {
      errs.confirmPassword = t('validation.required');
    } else if (password !== confirmPassword) {
      errs.confirmPassword = t('validation.passwordMismatch');
    }
    return errs;
  }

  function getProfilePasswordErrors(): Record<string, string> {
    const errs: Record<string, string> = {};
    const profilePasswordError = passwordRuleError(profilePassword);
    if (profilePasswordError != null) errs.profilePassword = profilePasswordError;
    if (profilePasswordConfirm.trim() === '') {
      errs.profilePasswordConfirm = t('validation.required');
    } else if (profilePassword !== profilePasswordConfirm) {
      errs.profilePasswordConfirm = t('validation.passwordMismatch');
    }
    return errs;
  }

  const passwordErrors = getPasswordErrors();
  const profilePasswordErrors = getProfilePasswordErrors();

  const needsPassword =
    pendingProfile != null && pendingProfile >= 1 && pendingProfile < 3 && !hasPassword;
  const showProfileConfirm = pendingProfile != null && !needsPassword;
  // An OCPP 2.0.1 station reports no network interface, so the operator picks it.
  const needsNetworkInterface =
    ocppProtocol === 'ocpp2.0.1' &&
    isOnline &&
    pendingProfile != null &&
    pendingProfile > securityProfile;
  const networkInterfaceField = needsNetworkInterface && (
    <FormField
      id="network-interface"
      label={t('stations.networkInterface')}
      help={t('stations.networkInterfaceHelp')}
    >
      <Select
        id="network-interface"
        value={networkInterface}
        onChange={(e) => {
          setNetworkInterface(e.target.value as Ocpp201NetworkInterface);
        }}
        disabled={updateProfileMutation.isPending}
      >
        {OCPP201_NETWORK_INTERFACES.map((value) => (
          <option key={value} value={value}>
            {value.startsWith('Wireless')
              ? t('stations.networkInterfaceWireless', { n: value.slice(-1) })
              : t('stations.networkInterfaceWired', { n: value.slice(-1) })}
          </option>
        ))}
      </Select>
    </FormField>
  );

  // The usual reason for a refused change to TLS.
  const tlsHint =
    (pendingProfile ?? 0) >= 2 &&
    getApiErrorCode(updateProfileMutation.error) === 'STATION_SECURITY_CHANGE_REJECTED' ? (
      <p className="text-sm text-muted-foreground">{t('stations.tlsNeedsCertificate')}</p>
    ) : null;

  const passwordTakenOver = tookNewPassword(updateProfileMutation.error) ? (
    <p className="text-sm text-muted-foreground">{t('stations.newPasswordInUse')}</p>
  ) : null;

  const logsTotalPages = logsPageCount(logsResponse?.total ?? 0);

  // A profile change (PATCH /v1/stations/:id) needs stations:write and the
  // security profile permission. Password changes and rotation need stations:write.
  const canWriteStations = useHasPermission('stations:write');
  const canChangeProfile = useHasPermission(SECURITY_PROFILE_PERMISSION) && canWriteStations;

  return (
    <>
      {installOpen && certificate != null && (
        <InstallCertificateDialog
          stationId={stationDbId}
          certificate={certificate}
          onClose={() => {
            setInstallOpen(false);
          }}
        />
      )}
      <ConfirmDialog
        open={unconfirmed != null}
        onOpenChange={() => {
          setUnconfirmed(null);
        }}
        title={t(CONFIRMATIONS[unconfirmed?.code ?? 'CHARGER_MAY_STILL_SWITCH'].title)}
        description={t(CONFIRMATIONS[unconfirmed?.code ?? 'CHARGER_MAY_STILL_SWITCH'].text)}
        confirmLabel={t('chargerCertificates.profile3.confirmButton')}
        isPending={updateProfileMutation.isPending}
        onConfirm={() => {
          if (unconfirmed != null) {
            updateProfileMutation.mutate({
              ...unconfirmed.data,
              ...CONFIRMATIONS[unconfirmed.code].confirmed,
            });
          }
          return false;
        }}
      />
      {/* Security Profile & Credentials */}
      <TabPanel title={t('stations.security')} bodyClassName="space-y-4">
        <div className="flex items-center gap-3">
          <SecurityProfileBadge profile={securityProfile} ocppProtocol={ocppProtocol} />
          <span className="text-sm text-muted-foreground">
            {t(getProfileDescLabel(securityProfile, is16))}
          </span>
        </div>

        {offeredPassword != null && (
          <Alert variant="info">
            <Info className="h-4 w-4" />
            <AlertDescription className="flex flex-1 flex-wrap items-center justify-between gap-2">
              <span>
                {t(
                  offeredPassword.restartNeeded
                    ? 'stations.twoPasswordsRestart'
                    : 'stations.twoPasswords',
                  { since: formatDateTime(offeredPassword.since, timezone) },
                )}
              </span>
              {canWriteStations && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setOldOnlyOpen(true);
                  }}
                >
                  {t('stations.oldPasswordOnly')}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        {pendingSecurityProfile != null && (
          <Alert variant="info">
            <Info className="h-4 w-4" />
            <AlertDescription className="flex flex-1 flex-wrap items-center justify-between gap-2">
              <span>
                {t('stations.profileUpgradePending', { profile: pendingSecurityProfile })}
              </span>
              {canChangeProfile && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={updateProfileMutation.isPending}
                  onClick={() => {
                    updateProfileMutation.mutate({ securityProfile });
                  }}
                >
                  {t('stations.cancelProfileUpgrade')}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}

        {
          <>
            <div className="flex items-center gap-2 flex-wrap">
              {canChangeProfile && (
                <Label htmlFor="security-profile" className="text-sm whitespace-nowrap">
                  {t('stations.changeProfile')}:
                </Label>
              )}
              {canChangeProfile && (
                <Select
                  id="security-profile"
                  value={String(pendingProfile ?? securityProfile)}
                  onChange={(e) => {
                    handleProfileSelect(Number(e.target.value));
                  }}
                  disabled={updateProfileMutation.isPending}
                >
                  {/* A connected station cannot be moved to a lower profile over OCPP. */}
                  {[0, 1, 2, 3].map((profile) => (
                    <option
                      key={profile}
                      value={String(profile)}
                      disabled={
                        (isOnline && profile < securityProfile) ||
                        (profile === 3 &&
                          ((!byHand && profile3Problem != null) || lacksCertificate))
                      }
                    >
                      {t(PROFILE_LABELS[profile] ?? 'stations.sp0')}
                    </option>
                  ))}
                </Select>
              )}
              {canChangeProfile && isOnline && securityProfile > 0 && pendingProfile == null && (
                <p className="basis-full text-xs text-muted-foreground">
                  {t('stations.lowerProfileHint')}
                </p>
              )}
              {canChangeProfile && lacksCertificate && pendingProfile == null && (
                <p className="basis-full text-xs text-muted-foreground">
                  {t('chargerCertificates.profile3.noCertificate')}
                  {canReadCertificates && ` ${t('chargerCertificates.profile3.noCertificateTab')}`}
                </p>
              )}
              {canChangeProfile && !byHand && securityProfile < 3 && pendingProfile == null && (
                <p className="basis-full text-xs text-muted-foreground">
                  {profile3Problem == null
                    ? t('chargerCertificates.profile3.needsCertificate')
                    : t('chargerCertificates.profile3.unavailable', {
                        reason: t(
                          `chargerCertificates.reason.${profile3Problem}` as 'chargerCertificates.reason.blocked',
                        ),
                      })}{' '}
                  {profile3Problem === 'no_authority' && (
                    <EntityLink
                      to="/settings?tab=security&sub=charger-certificates"
                      className="text-link hover:underline"
                      fallback={null}
                    >
                      {t('chargerCertificates.setup.open')}
                    </EntityLink>
                  )}
                </p>
              )}
              {canWriteStations &&
                securityProfile >= 1 &&
                securityProfile < 3 &&
                pendingProfile == null && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        if (!showPasswordForm) {
                          setPassword('');
                          setConfirmPassword('');
                        }
                        setShowPasswordForm(!showPasswordForm);
                      }}
                    >
                      {t('stations.changePassword')}
                    </Button>
                    {hasPassword && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (showPasswordForm) {
                            resetPasswordForm();
                          } else {
                            handleRotateCredentials();
                          }
                        }}
                      >
                        <RotateCcw className="h-4 w-4" />
                        {t('stations.rotateCredentials')}
                      </Button>
                    )}
                  </>
                )}
            </div>
            {canWriteStations &&
              securityProfile >= 1 &&
              securityProfile < 3 &&
              pendingProfile == null && (
                <p className="text-xs text-muted-foreground">{t('stations.rotateHelpText')}</p>
              )}
            {securityProfile === 3 && pendingProfile == null && (
              <p className="text-xs text-muted-foreground">
                {t('stations.sp3CertNote')}
                {canReadCertificates && ` ${t('stations.sp3CertTab')}`}
              </p>
            )}

            {/* Inline password form when upgrading to a password-based profile */}
            {needsPassword && (
              <div className="rounded-md border p-4 space-y-3">
                <p className="text-sm font-medium">{t('stations.passwordRequiredForProfile')}</p>
                <FormField
                  id="profile-password"
                  label={t('stations.password')}
                  error={hasSubmittedProfilePassword && profilePasswordErrors.profilePassword}
                >
                  <PasswordInput
                    id="profile-password"
                    value={profilePassword}
                    onChange={(e) => {
                      setProfilePassword(e.target.value);
                    }}
                    placeholder={t('stations.passwordPlaceholder', passwordRules)}
                  />
                </FormField>
                <FormField
                  id="profile-password-confirm"
                  label={t('stations.confirmPassword')}
                  error={
                    hasSubmittedProfilePassword && profilePasswordErrors.profilePasswordConfirm
                  }
                >
                  <PasswordInput
                    id="profile-password-confirm"
                    value={profilePasswordConfirm}
                    onChange={(e) => {
                      setProfilePasswordConfirm(e.target.value);
                    }}
                  />
                </FormField>
                {networkInterfaceField}
                {!isOnline && <FieldError>{t('stations.profileChangeOcppOffline')}</FieldError>}
                <SaveError error={updateProfileMutation.error} />
                {tlsHint}
                {passwordTakenOver}
                <div className="flex justify-end gap-2">
                  <CancelButton onClick={resetPendingProfile} />
                  <SaveButton
                    access={['stations:write', SECURITY_PROFILE_PERMISSION]}
                    isPending={updateProfileMutation.isPending}
                    type="button"
                    onClick={() => {
                      setHasSubmittedProfilePassword(true);
                      if (Object.keys(profilePasswordErrors).length > 0) return;
                      handleProfileSave();
                    }}
                    label={t('stations.savePassword')}
                  />
                </div>
              </div>
            )}

            {/* Inline profile change confirm */}
            {showProfileConfirm && (
              <div className="rounded-md border p-4 space-y-3">
                <p className="text-sm font-medium">{t('stations.changeProfile')}</p>
                {isOnline && (
                  <p className="text-xs text-muted-foreground">
                    {t('stations.profileChangeOnline')}
                  </p>
                )}
                {networkInterfaceField}
                {!isOnline && <FieldError>{t('stations.profileChangeOcppOffline')}</FieldError>}
                {pendingProfile === 3 && (
                  <InfoNote tone="warning">
                    {t('chargerCertificates.profile3.byHand')}
                    {canReadCertificates && ` ${t('chargerCertificates.profile3.byHandTab')}`}
                  </InfoNote>
                )}
                <SaveError error={updateProfileMutation.error} />
                {tlsHint}
                {passwordTakenOver}
                <div className="flex justify-end gap-2">
                  <CancelButton onClick={resetPendingProfile} />
                  <SaveButton
                    access={['stations:write', SECURITY_PROFILE_PERMISSION]}
                    isPending={updateProfileMutation.isPending}
                    type="button"
                    onClick={handleProfileSave}
                  />
                </div>
              </div>
            )}

            {/* Inline change password form */}
            {showPasswordForm && !needsPassword && (
              <div className="rounded-md border p-4 space-y-3">
                <p className="text-sm font-medium">{t('stations.changePassword')}</p>
                <FormField
                  id="new-password"
                  label={t('stations.newPassword')}
                  error={hasSubmittedPassword && passwordErrors.password}
                >
                  <PasswordInput
                    id="new-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                    }}
                    placeholder={t('stations.passwordPlaceholder', passwordRules)}
                  />
                </FormField>
                <FormField
                  id="confirm-password"
                  label={t('stations.confirmPassword')}
                  error={hasSubmittedPassword && passwordErrors.confirmPassword}
                >
                  <PasswordInput
                    id="confirm-password"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                    }}
                  />
                </FormField>
                {!isOnline && <FieldError>{t('stations.changePasswordOcppOffline')}</FieldError>}
                {setPasswordMutation.isError && (
                  <SaveError>{passwordErrorText(setPasswordMutation.error)}</SaveError>
                )}
                <div className="flex justify-end gap-2">
                  <CancelButton onClick={resetPasswordForm} />
                  <SaveButton
                    access="stations:write"
                    isPending={setPasswordMutation.isPending}
                    type="button"
                    onClick={() => {
                      setHasSubmittedPassword(true);
                      if (Object.keys(passwordErrors).length > 0) return;
                      if (isOnline) {
                        setPasswordConfirmOpen(true);
                      } else {
                        setPasswordMutation.mutate(password);
                      }
                    }}
                    label={t('stations.changePassword')}
                  />
                </div>
              </div>
            )}

            <div className="border-t pt-4">
              <div className="flex items-center gap-3">
                <span className="text-sm">{t('stations.passwordStatus')}</span>
                <Badge
                  variant={passwordRefused ? 'destructive' : hasPassword ? 'default' : 'outline'}
                >
                  {passwordRefused
                    ? t('stations.passwordRefused')
                    : hasPassword
                      ? t('stations.passwordSet')
                      : t('stations.passwordNotSet')}
                </Badge>
              </div>
              {passwordRefused && (
                <InfoNote tone="warning" className="mt-2">
                  {t('stations.passwordRefusedHint')}
                </InfoNote>
              )}
            </div>
          </>
        }
      </TabPanel>

      {/* Security Event Log */}
      <TabPanel title={t('stations.securityLog')}>
        {!canReadSecurityEvents && (
          <p className="mb-4 text-sm text-muted-foreground" data-testid="security-events-hidden">
            {t('stations.securityEventsHidden')}
          </p>
        )}
        {/* Four columns from lg; From and To take two each, so the date field and the time selects fit
            on one line from xl and wrap onto two lines below it, never past their column. */}
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 items-start">
          {canReadSecurityEvents && (
            <FormField
              id="security-logs-source"
              label={t('stations.securityLogSource')}
              labelClassName="text-xs"
              compact
            >
              <Select
                id="security-logs-source"
                value={logsSource}
                onChange={(e) => {
                  const source = e.target.value as '' | 'connection' | 'security';
                  setLogsSource(source);
                  setLogsEvent('');
                  // Connection rows have no severity.
                  if (source === 'connection') setLogsSeverity('');
                  setLogsPage(1);
                }}
              >
                <option value="">{t('common.all')}</option>
                <option value="connection">{t('stations.securityLogSourceConnection')}</option>
                <option value="security">{t('stations.securityLogSourceSecurity')}</option>
              </Select>
            </FormField>
          )}
          <FormField
            id="security-logs-event"
            label={t('stations.eventType')}
            as="custom"
            labelClassName="text-xs"
            compact
          >
            {logsSource === 'connection' ? (
              <Select
                id="security-logs-event"
                value={logsEvent}
                onChange={(e) => {
                  setLogsEvent(e.target.value);
                  setLogsPage(1);
                }}
              >
                <option value="">{t('common.all')}</option>
                {CONNECTION_EVENTS.map((evt) => (
                  <option key={evt} value={evt}>
                    {securityEventLabel(t, evt)}
                  </option>
                ))}
              </Select>
            ) : (
              <Combobox
                id="security-logs-event"
                placeholder={t('stations.eventTypePlaceholder')}
                value={logsEvent}
                options={eventOptions.map((option) => option.text)}
                onChange={(next) => {
                  setLogsEvent(next);
                  setLogsPage(1);
                }}
              />
            )}
          </FormField>
          {canReadSecurityEvents && (
            <FormField
              id="security-logs-severity"
              label={t('common.severity')}
              labelClassName="text-xs"
              compact
            >
              <Select
                id="security-logs-severity"
                value={logsSeverity}
                disabled={logsSource === 'connection'}
                onChange={(e) => {
                  setLogsSeverity(e.target.value);
                  setLogsPage(1);
                }}
              >
                <option value="">{t('common.all')}</option>
                {SECURITY_SEVERITIES.map((severity) => (
                  <option key={severity} value={severity}>
                    {t(`severity.${severity}`)}
                  </option>
                ))}
              </Select>
            </FormField>
          )}
          <DateTimeRangeControl
            id="security-logs"
            layout="fields"
            size="sm"
            cellClassName="lg:col-span-2"
            from={logsFrom}
            to={logsTo}
            onFromChange={(next) => {
              setLogsFrom(next);
              setLogsPage(1);
            }}
            onToChange={(next) => {
              setLogsTo(next);
              setLogsPage(1);
            }}
            labels={{ from: t('common.from'), to: t('common.to') }}
          />
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.timestamp')}</TableHead>
                <TableHead>{t('common.source')}</TableHead>
                <TableHead>{t('stations.eventType')}</TableHead>
                <TableHead>{t('common.severity')}</TableHead>
                <TableHead>{t('stations.remoteAddress')}</TableHead>
                <TableHead>{t('common.details')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logsLoading ? (
                <TableStateRow colSpan={6}>
                  <LoadingState />
                </TableStateRow>
              ) : logsError ? (
                <TableStateRow colSpan={6}>
                  <ErrorState
                    onRetry={() => {
                      void refetchLogs();
                    }}
                  />
                </TableStateRow>
              ) : logsResponse == null || logsResponse.data.length === 0 ? (
                <TableStateRow colSpan={6}>
                  <EmptyState>{t('stations.noSecurityLogs')}</EmptyState>
                </TableStateRow>
              ) : (
                logsResponse.data.map((log) => {
                  const metadata = log.metadata;
                  const isExpanded = metadata != null && expandedLogId === log.id;
                  const toggle = (): void => {
                    setExpandedLogId(isExpanded ? null : log.id);
                  };
                  const detailId = `security-log-${log.id.replace(':', '-')}-details`;
                  return (
                    <Fragment key={log.id}>
                      <TableRow
                        className={metadata != null ? 'cursor-pointer' : undefined}
                        data-testid={`security-log-row-${log.id}`}
                        onClick={metadata != null ? toggle : undefined}
                      >
                        <TableCell className="text-xs text-muted-foreground">
                          {formatDateTime(log.createdAt, timezone)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={log.source === 'security' ? 'info' : 'secondary'}>
                            {t(
                              `stations.securityLogSource${log.source === 'security' ? 'Security' : 'Connection'}`,
                            )}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Tooltip content={log.event}>
                            <Badge variant="outline">{securityEventLabel(t, log.event)}</Badge>
                          </Tooltip>
                        </TableCell>
                        <TableCell>
                          {log.severity != null ? (
                            <SeverityBadge severity={log.severity} />
                          ) : (
                            <span className="text-xs text-muted-foreground">-</span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">{log.remoteAddress ?? '-'}</TableCell>
                        <TableCell className="max-w-md text-xs text-muted-foreground">
                          {metadata != null ? (
                            <JsonPreviewToggle
                              value={metadata}
                              expanded={isExpanded}
                              onToggle={toggle}
                              controlsId={detailId}
                            />
                          ) : (
                            '-'
                          )}
                        </TableCell>
                      </TableRow>
                      {isExpanded && (
                        <ExpandedTableRow colSpan={6}>
                          <JsonDetailBlock id={detailId} value={metadata} />
                        </ExpandedTableRow>
                      )}
                    </Fragment>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
        <div className="mt-4">
          <Pagination page={logsPage} totalPages={logsTotalPages} onPageChange={setLogsPage} />
        </div>
      </TabPanel>

      {/* Profile Change Confirm Dialog (online) */}
      <ConfirmDialog
        open={profileConfirmOpen}
        onOpenChange={(open) => {
          if (!open) resetPendingProfile();
        }}
        title={t('stations.changeProfile')}
        description={t('stations.profileChangeOcppOnline', { stationId })}
        confirmLabel={t('stations.changeProfile')}
        onConfirm={() => {
          // The form stays open until the station answered, so it can show a refusal.
          handleProfileConfirm();
          setProfileConfirmOpen(false);
          return false;
        }}
      />

      <ConfirmDialog
        open={oldOnlyOpen}
        onOpenChange={setOldOnlyOpen}
        title={t('stations.oldPasswordOnly')}
        description={t('stations.oldPasswordOnlyConfirm', { stationId })}
        confirmLabel={t('stations.oldPasswordOnly')}
        isPending={oldPasswordOnlyMutation.isPending}
        onConfirm={() => {
          oldPasswordOnlyMutation.mutate();
        }}
      />

      {/* Change Password Confirm Dialog */}
      <ConfirmDialog
        open={passwordConfirmOpen}
        onOpenChange={setPasswordConfirmOpen}
        title={t('stations.changePassword')}
        description={t('stations.changePasswordConfirm', { stationId })}
        confirmLabel={t('stations.changePassword')}
        onConfirm={() => {
          setPasswordMutation.mutate(password);
        }}
      />
    </>
  );
}
