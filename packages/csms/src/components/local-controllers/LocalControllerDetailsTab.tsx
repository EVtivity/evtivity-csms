// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TabPanel } from '@/components/ui/tab-panel';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { InfoNote } from '@/components/ui/info-note';
import { SaveError } from '@/components/ui/field-error';
import { EntityLink } from '@/components/entity-link';
import { RemoveButton } from '@/components/remove-button';
import { SendButton } from '@/components/send-button';
import { PushButton } from '@/components/push-button';
import { VerifyButton } from '@/components/verify-button';
import { useToast } from '@/components/ui/toast';
import { StationCertificateCard } from '@/components/charger-certificates/StationCertificateCard';
import { LocalControllerFunctionsPanel } from './LocalControllerFunctionsPanel';
import { LocalControllerCsoNamePanel } from './LocalControllerCsoNamePanel';
import { LocalControllerPasswordPanel } from './LocalControllerPasswordPanel';
import { LocalControllerSetupPanel } from './LocalControllerSetupPanel';
import { LocalControllerUpdatePanel } from './LocalControllerUpdatePanel';
import { LocalControllerHeldMessages } from './LocalControllerHeldMessages';
import { StackLevelNotice } from './StackLevelNotice';
import { api } from '@/lib/api';
import { certificateOnlyError } from '@/lib/field-checks';
import { useFormErrors } from '@/hooks/use-form-errors';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import {
  LOCAL_CONTROLLERS_KEY,
  certificateDaysLeft,
  type LocalControllerDetail,
  type MemberListDelivery,
} from './local-controller-types';

type CommandDelivery = 'accepted' | 'rejected' | 'unreachable';

/** The controller's own connection, what it reported, its member list and its certificate. */
export function LocalControllerDetailsTab({
  controller,
  onDeleted,
}: {
  controller: LocalControllerDetail;
  onDeleted: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [signCsrId, setSignCsrId] = useState<number | null>(null);
  const [chain, setChain] = useState('');
  const [signSubmitted, setSignSubmitted] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [confirmInstall, setConfirmInstall] = useState(false);
  const na = t('common.na');
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
  };

  const resend = useMutation({
    mutationFn: () =>
      api.post<{ memberList: MemberListDelivery }>(
        `/v1/local-controllers/${controller.id}/member-list/send`,
        {},
      ),
    onSuccess: (result) => {
      refresh();
      toast({
        title: t(`localControllers.memberList.${result.memberList}`),
        variant: result.memberList === 'accepted' ? 'success' : 'destructive',
      });
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/v1/local-controllers/${controller.id}`),
    onSuccess: () => {
      refresh();
      onDeleted();
    },
  });
  const caSigns = controller.operatorCaConfigured;
  const sign = useMutation({
    mutationFn: (csrId: number) =>
      api.post(
        `/v1/local-controllers/${controller.id}/certificate-requests/${String(csrId)}/sign`,
        caSigns ? {} : { certificateChain: chain },
      ),
    onSuccess: () => {
      setSignCsrId(null);
      setChain('');
      refresh();
      toast({ title: t('localControllers.certificate.signed'), variant: 'success' });
    },
  });
  const chainError = caSigns
    ? undefined
    : signSubmitted && chain.trim() === ''
      ? t('validation.required')
      : certificateOnlyError(t, chain);
  const { errors: signErrors, saveError: signError } = useFormErrors(
    sign,
    chainError == null ? {} : { certificateChain: chainError },
    { certificateChain: chain },
  );

  const replace = useMutation({
    mutationFn: () =>
      api.post<{ delivery: CommandDelivery }>(
        `/v1/local-controllers/${controller.id}/certificate/replace`,
        {},
      ),
    onSuccess: (result) => {
      setConfirmReplace(false);
      refresh();
      toast({
        title: t(`localControllers.certificate.replace.${result.delivery}`),
        variant: result.delivery === 'accepted' ? 'success' : 'destructive',
      });
    },
  });
  const installCa = useMutation({
    mutationFn: () =>
      api.post<{ accepted: number; rejected: number; unreachable: number }>(
        `/v1/local-controllers/${controller.id}/members/install-ca`,
        {},
      ),
    onSuccess: (result) => {
      setConfirmInstall(false);
      toast({
        title: t('localControllers.certificate.installCa.result', result),
        variant: result.rejected + result.unreachable === 0 ? 'success' : 'destructive',
      });
    },
  });

  const daysLeft = certificateDaysLeft(controller.certificateExpiresAt);
  const pending = controller.certificateRequests.filter((c) => c.status === 'pending');

  return (
    <div className="space-y-6">
      <LocalControllerHeldMessages controller={controller} />
      <StackLevelNotice stations={controller.members.filter((m) => m.stackLevelUnknown === true)} />
      {controller.stationTrustProblem != null && (
        <Alert variant="warning">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {t(
              controller.stationTrustProblem.reason === 'refused' && controller.versionCompatible
                ? 'localControllers.trustProblem.refusedUpToDate'
                : `localControllers.trustProblem.${controller.stationTrustProblem.reason}`,
              { count: controller.stationTrustProblem.chargers },
            )}
          </AlertDescription>
        </Alert>
      )}
      <TabPanel
        title={t('common.details')}
        actions={
          <RemoveButton
            access="stations:write"
            label={t('localControllers.detail.delete')}
            onClick={() => {
              remove.reset();
              setConfirmDelete(true);
            }}
          />
        }
      >
        {controller.firmwareVersion != null && !controller.versionCompatible && (
          <Alert variant="warning" className="mb-4">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              {t('localControllers.detail.updateVersion', { version: controller.minimumVersion })}
            </AlertDescription>
          </Alert>
        )}
        <DescriptionList layout="grid" columns={2}>
          <DescriptionItem label={t('localControllers.fields.site')}>
            <EntityLink to={`/sites/${controller.siteId}`} className="text-link hover:underline">
              {controller.siteName ?? t('common.unnamedSite')}
            </EntityLink>
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.fields.dnsName')}>
            {controller.dnsName}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.fields.securityProfile')}>
            {controller.securityProfile === 3
              ? t('localControllers.new.profile3')
              : t('localControllers.new.profile2')}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.fields.version')}>
            {controller.firmwareVersion ?? na}
          </DescriptionItem>
          {controller.packageVersion != null && (
            <DescriptionItem label={t('localControllers.fields.packageVersion')}>
              {controller.packageVersion}
            </DescriptionItem>
          )}
          <DescriptionItem label={t('localControllers.fields.lastMessage')}>
            {controller.lastHeartbeat != null
              ? formatDateTime(controller.lastHeartbeat, timezone)
              : na}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.fields.extension')}>
            {t(`localControllers.extension.${controller.extension ?? 'unknown'}`)}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.fields.stationUrl')}>
            {controller.lcUrl ?? na}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.fields.connection')}>
            <EntityLink to={`/stations/${controller.id}`} className="text-link hover:underline">
              {t('localControllers.detail.openConnection')}
            </EntityLink>
          </DescriptionItem>
        </DescriptionList>
      </TabPanel>

      <LocalControllerSetupPanel controller={controller} />

      <StationCertificateCard stationId={controller.id} timezone={timezone} ofController />

      <LocalControllerFunctionsPanel controller={controller} />

      <LocalControllerCsoNamePanel controller={controller} />

      {controller.securityProfile === 2 && <LocalControllerPasswordPanel controller={controller} />}

      <LocalControllerUpdatePanel controller={controller} />

      <TabPanel
        title={t('localControllers.memberList.title')}
        description={
          controller.extension === 'standard'
            ? undefined
            : t('localControllers.memberList.description')
        }
        actions={
          controller.extension === 'standard' ? undefined : (
            <SendButton
              access={['stations:write', 'settings.stationConfig:write']}
              label={t('localControllers.memberList.send')}
              variant="outline"
              pending={resend.isPending}
              onClick={() => {
                resend.mutate();
              }}
            />
          )
        }
      >
        {controller.extension === 'standard' ? (
          <p className="text-sm text-muted-foreground">
            {t('localControllers.memberList.notApplicable')}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant={controller.memberListCurrent ? 'success' : 'warning'}>
              {controller.memberListCurrent
                ? t('localControllers.memberList.current')
                : t('localControllers.memberList.notCurrent')}
            </Badge>
            {controller.memberListAcceptedAt != null && (
              <span className="text-muted-foreground">
                {t('localControllers.memberList.acceptedAt', {
                  time: formatDateTime(controller.memberListAcceptedAt, timezone),
                })}
              </span>
            )}
          </div>
        )}
        {resend.isError && <SaveError error={resend.error} />}
      </TabPanel>

      <TabPanel
        title={t('localControllers.certificate.title')}
        description={
          caSigns
            ? t('localControllers.certificate.descriptionAutomatic')
            : t('localControllers.certificate.description')
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SendButton
              access={['stations:write', 'certificates:write']}
              variant="outline"
              label={t('localControllers.certificate.replace.action')}
              onClick={() => {
                replace.reset();
                setConfirmReplace(true);
              }}
            />
            {caSigns && controller.members.length > 0 && (
              <PushButton
                access={['stations:write', 'certificates:write']}
                label={t('localControllers.certificate.installCa.action')}
                onClick={() => {
                  installCa.reset();
                  setConfirmInstall(true);
                }}
              />
            )}
          </div>
        }
      >
        <DescriptionList layout="grid" columns={2}>
          <DescriptionItem label={t('localControllers.certificate.expires')}>
            {controller.certificateExpiresAt != null ? (
              <span className="flex flex-wrap items-center gap-2">
                {formatDateTime(controller.certificateExpiresAt, timezone)}
                {daysLeft != null && daysLeft <= 30 && (
                  <Badge variant={daysLeft <= 7 ? 'destructive' : 'warning'}>
                    {t('localControllers.certificate.daysLeft', { count: Math.max(daysLeft, 0) })}
                  </Badge>
                )}
              </span>
            ) : (
              t('localControllers.certificate.none')
            )}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.certificate.customization')}>
            {controller.otherCertificateEnabled ? t('common.yes') : t('common.no')}
          </DescriptionItem>
        </DescriptionList>
        {caSigns && controller.autoSignHeld && (
          <InfoNote tone="warning" className="mt-4">
            {t('localControllers.certificate.heldAfterRename')}
          </InfoNote>
        )}
        {pending.length > 0 && (
          <div className="mt-4 space-y-2">
            {pending.map((csr) => (
              <div
                key={csr.id}
                className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="text-sm">
                  {t('localControllers.certificate.pendingRequest', {
                    time: formatDateTime(csr.createdAt, timezone),
                  })}
                </span>
                <VerifyButton
                  access={['stations:write', 'certificates:write']}
                  label={t('localControllers.certificate.sign')}
                  onClick={() => {
                    sign.reset();
                    setChain('');
                    setSignSubmitted(false);
                    setSignCsrId(csr.id);
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </TabPanel>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('localControllers.detail.deleteTitle')}
        description={t('localControllers.detail.deleteDescription')}
        confirmLabel={t('localControllers.detail.delete')}
        isPending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
          return false;
        }}
      >
        {remove.isError && <SaveError error={remove.error} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={signCsrId != null}
        onOpenChange={(open) => {
          if (!open) setSignCsrId(null);
        }}
        title={t('localControllers.certificate.signTitle')}
        description={
          caSigns
            ? t('localControllers.certificate.signWithCaDescription', { dns: controller.dnsName })
            : t('localControllers.certificate.signDescription', { dns: controller.dnsName })
        }
        confirmLabel={t('localControllers.certificate.sign')}
        variant="default"
        isPending={sign.isPending}
        asForm
        onConfirm={() => {
          setSignSubmitted(true);
          if (!caSigns && (chain.trim() === '' || certificateOnlyError(t, chain) != null)) {
            return false;
          }
          if (signCsrId != null) sign.mutate(signCsrId);
          return false;
        }}
      >
        {!caSigns && (
          <FormField
            id="lc-certificate-chain"
            label={t('localControllers.certificate.chain')}
            error={signErrors.certificateChain}
          >
            <Textarea
              id="lc-certificate-chain"
              rows={8}
              className="font-mono"
              value={chain}
              onChange={(e) => {
                setChain(e.target.value);
                sign.reset();
              }}
            />
          </FormField>
        )}
        {signError != null && <SaveError error={signError} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmReplace}
        onOpenChange={setConfirmReplace}
        title={t('localControllers.certificate.replace.title')}
        description={t('localControllers.certificate.replace.description')}
        confirmLabel={t('localControllers.certificate.replace.action')}
        variant="default"
        isPending={replace.isPending}
        onConfirm={() => {
          replace.mutate();
          return false;
        }}
      >
        {replace.isError && <SaveError error={replace.error} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmInstall}
        onOpenChange={setConfirmInstall}
        title={t('localControllers.certificate.installCa.title')}
        description={t('localControllers.certificate.installCa.description')}
        confirmLabel={t('localControllers.certificate.installCa.action')}
        variant="default"
        isPending={installCa.isPending}
        onConfirm={() => {
          installCa.mutate();
          return false;
        }}
      >
        {installCa.isError && <SaveError error={installCa.error} />}
      </ConfirmDialog>
    </div>
  );
}
