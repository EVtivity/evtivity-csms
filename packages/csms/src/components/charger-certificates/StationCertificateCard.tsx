// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, Check, Circle, Info, LoaderCircle, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { CancelButton } from '@/components/cancel-button';
import { EntityLink } from '@/components/entity-link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardSection } from '@/components/ui/card-section';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import type { IconBadgeTone } from '@/components/ui/icon-badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { Timeline, TimelineGroup, TimelineItem } from '@/components/ui/timeline';
import {
  localControllerKey,
  type LocalControllerDetail,
} from '@/components/local-controllers/local-controller-types';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { formatDate, formatDateTime } from '@/lib/timezone';
import { InstallCertificateDialog } from './InstallCertificateDialog';
import { commonNameOf } from './authority';
import { HEALTH_BADGE, nextRenewalText } from './devices';
import {
  currentText,
  isOpen,
  runSteps,
  stationCertificateKey,
  stationCertificateUrl,
  useDeviceTexts,
  useStationCertificate,
  type InstallRunView,
  type StationCertificate,
  type StepView,
} from './station-certificate';

const STEP_ICON: Record<StepView['state'], { icon: LucideIcon; tone: IconBadgeTone }> = {
  done: { icon: Check, tone: 'success' },
  current: { icon: LoaderCircle, tone: 'info' },
  failed: { icon: X, tone: 'destructive' },
  open: { icon: Circle, tone: 'muted' },
};

/** The client certificate of one charger: its status, or the steps while one is installed. */
export function StationCertificateCard({
  stationId,
  timezone,
  ofController = false,
}: {
  stationId: string;
  timezone: string;
  /** On the page of a Local Controller. */
  ofController?: boolean;
}): React.JSX.Element | null {
  const t = useDeviceTexts(ofController ? 'controller' : 'charger');
  const [open, setOpen] = useState<'install' | 'revoke' | 'allow' | null>(null);
  const canRead = useHasPermission('certificates:read');
  const canCertificates = useHasPermission('certificates:write');
  const canStations = useHasPermission('stations:write');
  const canConfigure = useHasPermission('settings.stationConfig:write');
  const canChange = canCertificates && canStations && canConfigure;
  const { data, isLoading, isLoadingError, refetch } = useStationCertificate(stationId);
  if (!canRead) return null;
  // A root on its way changes nothing about the certificate, and makes room for it.
  const rootRun = isOpen(data?.run) && data.run.kind === 'server_root';
  const running = isOpen(data?.run) && !rootRun;
  const lockedOut = data != null && !running && isLockedOut(data);

  return (
    <TabPanel
      title={t(ofController ? 'chargerCertificates.controllerCard' : 'chargerCertificates.card')}
      description={t(
        ofController
          ? 'chargerCertificates.controllerCardDescription'
          : 'chargerCertificates.cardDescription',
      )}
      isLoading={isLoading}
      isError={isLoadingError}
      onRetry={() => {
        void refetch();
      }}
      bodyClassName="space-y-4"
      actions={
        data != null && canChange ? (
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {data.activeCertificates > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setOpen('revoke');
                }}
              >
                {t('chargerCertificates.revokeCertificate')}
              </Button>
            )}
            {data.canAllowExpired && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setOpen('allow');
                }}
              >
                {t('chargerCertificates.allowExpired.button')}
              </Button>
            )}
            {running ? (
              <CancelRun stationId={stationId} run={data.run} />
            ) : lockedOut ? null : (
              <Button
                size="sm"
                onClick={() => {
                  setOpen('install');
                }}
              >
                {t(
                  data.securityProfile === 3
                    ? 'chargerCertificates.renewNow'
                    : 'chargerCertificates.installCertificate',
                )}
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      {data != null && (
        <>
          {data.expiredAllowedUntil != null && (
            <Alert variant="warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                {t('chargerCertificates.allowExpired.until', {
                  date: formatDateTime(data.expiredAllowedUntil, timezone),
                })}
              </AlertDescription>
            </Alert>
          )}
          {lockedOut && (
            <Alert variant="warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{t('chargerCertificates.lockedOut')}</AlertDescription>
            </Alert>
          )}
          {rootRun && (
            <Alert variant="info">
              <Info className="h-4 w-4" />
              <AlertDescription>{t('chargerCertificates.rootRun')}</AlertDescription>
            </Alert>
          )}
          {running ? (
            <RunningInstall certificate={data} run={data.run} timezone={timezone} />
          ) : (
            <CertificateFacts certificate={data} timezone={timezone} canChange={canChange} />
          )}
          <EntityLink
            to={`/certificates?search=${encodeURIComponent(data.device.name)}`}
            className="text-sm text-link hover:underline"
            fallback={null}
          >
            {t('chargerCertificates.showInList')}
          </EntityLink>
          {open === 'install' && !running && (
            <InstallCertificateDialog
              stationId={stationId}
              certificate={data}
              onClose={() => {
                setOpen(null);
              }}
            />
          )}
          {open === 'allow' && (
            <AllowExpiredDialog
              stationId={stationId}
              device={data.device}
              onClose={() => {
                setOpen(null);
              }}
            />
          )}
          {open === 'revoke' && (
            <RevokeDialog
              stationId={stationId}
              certificate={data}
              onClose={() => {
                setOpen(null);
              }}
            />
          )}
        </>
      )}
    </TabPanel>
  );
}

function CancelRun({
  stationId,
  run,
}: {
  stationId: string;
  run: InstallRunView | null;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const cancel = useMutation({
    meta: { errorToast: true },
    mutationFn: () =>
      api.post<StationCertificate>(`${stationCertificateUrl(stationId)}/cancel`, {}),
    onSuccess: (next) => {
      queryClient.setQueryData(stationCertificateKey(stationId), next);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: stationCertificateKey(stationId) }),
  });
  if (run?.cancellable !== true) return null;
  return (
    <CancelButton
      size="sm"
      label={t('chargerCertificates.cancelRun')}
      disabled={cancel.isPending}
      onClick={() => {
        cancel.mutate();
      }}
    />
  );
}

function Steps({
  run,
  timezone,
  t,
}: {
  run: InstallRunView;
  timezone: string;
  t: TFunction;
}): React.JSX.Element {
  const detail = ({ step, state }: StepView): string | null => {
    if (state === 'current') {
      return t(currentText(run) as 'chargerCertificates.run.now.queued', {
        date: formatDateTime(run.awaySince ?? run.stateSince, timezone),
      });
    }
    if (state === 'failed') return endText(run, t);
    if (state === 'open') return t('chargerCertificates.run.open');
    if (step === 'signed') return signedText(run, timezone, t);
    return t(`chargerCertificates.run.done.${step}`);
  };
  return (
    <Timeline aria-label={t('chargerCertificates.run.steps')}>
      <TimelineGroup>
        {runSteps(run).map((view) => (
          <TimelineItem
            key={view.step}
            testId={`step-${view.step}-${view.state}`}
            {...STEP_ICON[view.state]}
            busy={view.state === 'current'}
            time={view.at == null ? '' : formatDateTime(view.at, timezone, { timeStyle: 'medium' })}
            title={t(`chargerCertificates.run.step.${view.step}`)}
            badges={
              <span className="sr-only">
                {t(`chargerCertificates.run.stepState.${view.state}`)}
              </span>
            }
            detail={detail(view)}
          />
        ))}
      </TimelineGroup>
    </Timeline>
  );
}

/** Who signed the certificate and until when it is valid, as far as the CSMS knows it. */
function signedText(run: InstallRunView, timezone: string, t: TFunction): string | null {
  const { authorityName, certificateValidTo } = run;
  const name = authorityName == null ? null : commonNameOf(authorityName);
  const date = certificateValidTo == null ? null : formatDate(certificateValidTo, timezone);
  if (name != null && date != null) return t('chargerCertificates.run.done.signed', { name, date });
  if (name != null) return t('chargerCertificates.run.done.signedBy', { name });
  if (date != null) return t('chargerCertificates.run.done.signedUntil', { date });
  return null;
}

/** Why a run ended without success, with the words of the charger. */
function endText(run: InstallRunView, t: TFunction): string {
  if (run.state === 'cancelled') return t('chargerCertificates.run.cancelled');
  const reason = t(
    `chargerCertificates.reason.${run.reason ?? 'unknown'}` as 'chargerCertificates.reason.blocked',
  );
  return run.detail == null
    ? reason
    : `${reason} ${t('chargerCertificates.run.words', { detail: run.detail })}`;
}

function RunningInstall({
  certificate,
  run,
  timezone,
}: {
  certificate: StationCertificate;
  run: InstallRunView | null;
  timezone: string;
}): React.JSX.Element | null {
  const t = useDeviceTexts(certificate.device.type);
  if (run == null) return null;
  const by = run.startedByName ?? t(`chargerCertificates.run.startedBy.${run.startedBy}`);
  return (
    <>
      {run.state === 'not_back' && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <div>
            <AlertTitle>{t('chargerCertificates.run.notBackTitle')}</AlertTitle>
            <AlertDescription>{t('chargerCertificates.run.notBack')}</AlertDescription>
          </div>
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Steps run={run} timezone={timezone} t={t} />
        <DescriptionList className="self-start">
          <DescriptionItem label={t('common.status')}>
            <Badge variant={run.state === 'not_back' ? 'destructive' : 'info'}>
              {t(
                run.state === 'not_back'
                  ? 'chargerCertificates.run.notBackBadge'
                  : run.reason === 'waiting_for_car'
                    ? 'chargerCertificates.run.waitingForCar'
                    : run.reason === 'waiting_for_signature'
                      ? 'chargerCertificates.run.waitingForSignature'
                      : 'chargerCertificates.installing',
              )}
            </Badge>
          </DescriptionItem>
          {run.reason === 'waiting_for_signature' && (
            <DescriptionItem label={t('chargerCertificates.requests.title')}>
              <EntityLink
                to="/certificates?tab=requests"
                className="text-link hover:underline"
                fallback={null}
              >
                {t('chargerCertificates.run.signNow')}
              </EntityLink>
            </DescriptionItem>
          )}
          <DescriptionItem label={t('chargerCertificates.run.startedByLabel')}>
            {`${by}, ${formatDateTime(run.createdAt, timezone)}`}
          </DescriptionItem>
          <DescriptionItem label={t('chargerCertificates.run.untilDone')}>
            {t(
              run.kind === 'renewal'
                ? 'chargerCertificates.run.untilDoneRenewal'
                : 'chargerCertificates.run.untilDonePassword',
            )}
          </DescriptionItem>
          {/* From the switch on the charger has its new profile, and nothing leads back. */}
          {run.kind === 'install' && certificate.securityProfile < 3 && (
            <DescriptionItem label={t('chargerCertificates.run.ifItFails')}>
              {t(
                certificate.ocppProtocol === 'ocpp1.6'
                  ? 'chargerCertificates.run.fallback16'
                  : 'chargerCertificates.run.fallback',
                { profile: certificate.securityProfile },
              )}
            </DescriptionItem>
          )}
        </DescriptionList>
      </div>
    </>
  );
}

function CertificateFacts({
  certificate,
  timezone,
  canChange,
}: {
  certificate: StationCertificate;
  timezone: string;
  canChange: boolean;
}): React.JSX.Element {
  const { device, run, problem } = certificate;
  const t = useDeviceTexts(device.type);
  const none = t('chargerCertificates.next.none');
  const failed = run?.state === 'failed' || run?.state === 'cancelled' ? run : null;
  return (
    <>
      <DescriptionList layout="grid" columns={2}>
        <DescriptionItem label={t('common.status')}>
          <Badge variant={HEALTH_BADGE[device.status]}>
            {t(`chargerCertificates.health.${device.status}`)}
          </Badge>
        </DescriptionItem>
        <DescriptionItem label={t('chargerCertificates.columns.expires')}>
          {device.validTo == null ? none : formatDate(device.validTo, timezone)}
        </DescriptionItem>
        <DescriptionItem label={t('chargerCertificates.columns.lastRenewal')}>
          {device.renewedAt == null
            ? t('chargerCertificates.next.never')
            : formatDate(device.renewedAt, timezone)}
        </DescriptionItem>
        <DescriptionItem label={t('chargerCertificates.columns.nextRenewal')}>
          {nextRenewalText(device, t, timezone)}
        </DescriptionItem>
      </DescriptionList>
      {run?.state === 'done' && run.reason === 'alternating_certificates' && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{t('chargerCertificates.alternating')}</AlertDescription>
        </Alert>
      )}
      {failed != null && (
        <FailedRun
          run={failed}
          accepted={hasAcceptedCertificate(certificate)}
          timezone={timezone}
          t={t}
        />
      )}
      {device.mayStillSwitchUntil != null && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <div>
            <AlertTitle>
              {t('chargerCertificates.mayStillSwitch', {
                date: formatDate(device.mayStillSwitchUntil, timezone),
              })}
            </AlertTitle>
            <AlertDescription>{t('chargerCertificates.mayStillSwitchHelp')}</AlertDescription>
          </div>
        </Alert>
      )}
      {problem != null && (
        <ProblemNote certificate={certificate} timezone={timezone} canChange={canChange} />
      )}
    </>
  );
}

/** Whether the CSMS lets the charger in with a certificate it has. */
function hasAcceptedCertificate(certificate: StationCertificate): boolean {
  if (certificate.activeCertificates === 0) return false;
  return certificate.device.status !== 'expired' || certificate.expiredAllowedUntil != null;
}

/**
 * It signs in with a certificate only, and none counts: an installation could never reach it.
 * Behind another controller it signs in with the certificate of that controller.
 */
function isLockedOut({
  securityProfile,
  activeCertificates,
  problem,
}: StationCertificate): boolean {
  return (
    securityProfile === 3 &&
    activeCertificates === 0 &&
    problem !== 'behind_controller' &&
    problem !== 'other_controller'
  );
}

/** How the last run ended, and what it left on the charger. */
function FailedRun({
  run,
  accepted,
  timezone,
  t,
}: {
  run: InstallRunView;
  /** The CSMS still accepts a certificate of the charger. */
  accepted: boolean;
  timezone: string;
  t: TFunction;
}): React.JSX.Element {
  const sent = run.requestedAt != null;
  return (
    <CardSection className="space-y-4">
      <p className="text-sm font-medium">
        {t(
          run.state === 'cancelled'
            ? 'chargerCertificates.run.cancelledTitle'
            : 'chargerCertificates.run.failedTitle',
          { date: formatDateTime(run.finishedAt ?? run.stateSince, timezone) },
        )}
      </p>
      <Steps run={run} timezone={timezone} t={t} />
      <div className="space-y-1 text-sm">
        <p className="font-medium">{t('chargerCertificates.stays.title')}</p>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>
            {t(
              run.kind !== 'renewal'
                ? 'chargerCertificates.stays.signIn'
                : accepted
                  ? 'chargerCertificates.stays.renewal'
                  : 'chargerCertificates.stays.refused',
            )}
          </li>
          {sent && <li>{t('chargerCertificates.stays.roots')}</li>}
          {run.keepsCertificate && <li>{t('chargerCertificates.stays.certificate')}</li>}
          {run.keepsProfile && <li>{t('chargerCertificates.stays.profile')}</li>}
        </ul>
      </div>
    </CardSection>
  );
}

/** Why no installation can start now; Check Again where the charger itself said so. */
function ProblemNote({
  certificate,
  timezone,
  canChange,
}: {
  certificate: StationCertificate;
  timezone: string;
  canChange: boolean;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const { device, problem, supportCheckedAt } = certificate;
  const t = useDeviceTexts(device.type);
  const check = useMutation({
    mutationFn: () => api.post<StationCertificate>(`${stationCertificateUrl(device.id)}/check`, {}),
    onSuccess: (next) => {
      queryClient.setQueryData(stationCertificateKey(device.id), next);
    },
  });
  const setUp = [
    'no_authority',
    'tls_address_missing',
    'server_root_unknown',
    'address_ends_encryption',
    'address_other_host',
  ];
  return (
    <Alert variant="info">
      <Info className="h-4 w-4" />
      <div className="space-y-2">
        <AlertDescription>
          {t(`chargerCertificates.reason.${problem ?? ''}` as 'chargerCertificates.reason.blocked')}
          {problem === 'not_supported' &&
            supportCheckedAt != null &&
            ` ${t('chargerCertificates.checkedOn', { date: formatDateTime(supportCheckedAt, timezone, { dateStyle: 'medium', timeStyle: 'medium' }) })}`}
        </AlertDescription>
        {problem === 'not_supported' && canChange && (
          <Button
            className="relative"
            variant="outline"
            size="sm"
            disabled={check.isPending || !device.online}
            onClick={() => {
              check.mutate();
            }}
          >
            <ButtonPendingLabel pending={check.isPending}>
              {t('chargerCertificates.checkAgain')}
            </ButtonPendingLabel>
          </Button>
        )}
        {setUp.includes(problem ?? '') && (
          <EntityLink
            to="/settings?tab=security&sub=charger-certificates"
            className="text-sm text-link hover:underline"
            fallback={null}
          >
            {t('chargerCertificates.setup.open')}
          </EntityLink>
        )}
        {check.isError && <SaveError error={check.error} />}
      </div>
    </Alert>
  );
}

function AllowExpiredDialog({
  stationId,
  device: { name, type },
  onClose,
}: {
  stationId: string;
  device: StationCertificate['device'];
  onClose: () => void;
}): React.JSX.Element {
  const t = useDeviceTexts(type);
  const queryClient = useQueryClient();
  const allow = useMutation({
    mutationFn: () =>
      api.post<StationCertificate>(`/v1/stations/${stationId}/certificate/allow-expired`, {}),
    onSuccess: (next) => {
      queryClient.setQueryData(stationCertificateKey(stationId), next);
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('chargerCertificates.allowExpired.title', { name })}
      description={t('chargerCertificates.allowExpired.description')}
      confirmLabel={t('chargerCertificates.allowExpired.button')}
      isPending={allow.isPending}
      onConfirm={() => {
        allow.mutate();
        return false;
      }}
    >
      {allow.isError && <SaveError error={allow.error} />}
    </ConfirmDialog>
  );
}

/** Up to this many chargers a question names. */
const MAX_NAMES = 5;

function RevokeDialog({
  stationId,
  certificate,
  onClose,
}: {
  stationId: string;
  certificate: StationCertificate;
  onClose: () => void;
}): React.JSX.Element {
  const t = useDeviceTexts(certificate.device.type);
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () =>
      api.post<StationCertificate>(`/v1/stations/${stationId}/certificate/revoke`, {}),
    onSuccess: (next) => {
      queryClient.setQueryData(stationCertificateKey(stationId), next);
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
      onClose();
    },
  });
  const onlyWayIn = certificate.securityProfile === 3;
  // Their connections rest on the certificate of the controller too.
  const { data: controller } = useQuery({
    queryKey: localControllerKey(stationId),
    queryFn: () => api.get<LocalControllerDetail>(`/v1/local-controllers/${stationId}`),
    enabled: onlyWayIn && certificate.device.type === 'controller',
  });
  const behind = (controller?.members ?? []).filter((member) => member.securityProfile === 3);
  const mayStillSwitch =
    certificate.device.mayStillSwitchUntil != null ||
    (isOpen(certificate.run) && certificate.run.keepsProfile);
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      title={t('chargerCertificates.revoke.title', { name: certificate.device.name })}
      description={t('chargerCertificates.revoke.description')}
      confirmLabel={t('chargerCertificates.revokeCertificate')}
      isPending={revoke.isPending}
      onConfirm={() => {
        revoke.mutate();
        return false;
      }}
    >
      {onlyWayIn && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t(
              certificate.device.type === 'controller'
                ? 'chargerCertificates.revoke.locksOutController'
                : 'chargerCertificates.revoke.locksOut',
            )}
            {behind.length > 0 && (
              <span className="mt-2 block wrap-anywhere">
                {behind.length > MAX_NAMES
                  ? t('chargerCertificates.revoke.behindMany', { total: behind.length })
                  : t('chargerCertificates.revoke.behind', {
                      count: behind.length,
                      names: behind.map((member) => member.stationId).join(', '),
                    })}
              </span>
            )}
          </AlertDescription>
        </Alert>
      )}
      {!onlyWayIn && mayStillSwitch && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{t('chargerCertificates.revoke.mayStillSwitch')}</AlertDescription>
        </Alert>
      )}
      {!onlyWayIn && certificate.securityProfile > 0 && (
        <p className="text-sm text-muted-foreground">{t('chargerCertificates.revoke.password')}</p>
      )}
      {isOpen(certificate.run) && (
        <p className="text-sm text-muted-foreground">{t('chargerCertificates.revoke.endsRun')}</p>
      )}
      {revoke.isError && <SaveError error={revoke.error} />}
    </ConfirmDialog>
  );
}
