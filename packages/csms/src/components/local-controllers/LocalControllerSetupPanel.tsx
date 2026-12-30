// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CONTROLLER_SETUP_PAGE_VERSION,
  controllerDownloads,
  controllerInstallCommand,
  hasControllerSetupPage,
} from '@evtivity/lib/local-controller-update';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CopyButton } from '@/components/ui/copy-button';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { TabPanel } from '@/components/ui/tab-panel';
import { GenerateButton } from '@/components/generate-button';
import { RemoveButton } from '@/components/remove-button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { API_BASE_URL } from '@/lib/config';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { LOCAL_CONTROLLERS_KEY, type LocalControllerDetail } from './local-controller-types';

interface SetupCode {
  code: string;
  expiresAt: string;
}

/** The address the installer reaches this CSMS under: where this page sends its own requests. */
function csmsAddress(): string {
  return new URL(API_BASE_URL === '' ? '/' : API_BASE_URL, window.location.origin).href.replace(
    /\/+$/,
    '',
  );
}

const setupAccess = ['stations:write', 'settings.stationConfig:write'] as const;

/**
 * How the controller is installed, the packages of the matching release (only
 * for platforms it has) and the one-time setup code the installer asks for.
 */
export function LocalControllerSetupPanel({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<'create' | 'revoke' | null>(null);
  const [created, setCreated] = useState<SetupCode | null>(null);
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
  };

  const create = useMutation({
    mutationFn: () => api.post<SetupCode>(`/v1/local-controllers/${controller.id}/setup-code`, {}),
    onSuccess: (code) => {
      setDialog(null);
      setCreated(code);
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: () => api.delete(`/v1/local-controllers/${controller.id}/setup-code`),
    onSuccess: () => {
      setDialog(null);
      refresh();
      toast({ title: t('localControllers.setup.revoked'), variant: 'success' });
    },
  });

  const address = csmsAddress();
  const downloads = controllerDownloads(controller.releaseVersion);
  const { releaseVersion, setupProblem, setupCodeExpiresAt } = controller;
  const shown: [string, string, string][] =
    created == null
      ? []
      : [
          ['lc-setup-address', t('localControllers.setup.csmsAddress'), address],
          ['lc-setup-code', t('localControllers.setup.code'), created.code],
          // Only a release with packages has the installer.
          ...(downloads.length === 0
            ? []
            : [
                [
                  'lc-setup-command',
                  t('localControllers.setup.linuxCommand'),
                  controllerInstallCommand({
                    version: releaseVersion,
                    csmsAddress: address,
                    code: created.code,
                  }),
                ] as [string, string, string],
              ]),
        ];

  return (
    <>
      <TabPanel
        title={t('localControllers.setup.title')}
        description={t('localControllers.setup.description')}
        actions={
          <>
            {setupCodeExpiresAt != null && (
              <RemoveButton
                access={setupAccess}
                label={t('localControllers.setup.revoke')}
                onClick={() => {
                  revoke.reset();
                  setDialog('revoke');
                }}
              />
            )}
            <GenerateButton
              access={setupAccess}
              label={t('localControllers.setup.create')}
              disabled={setupProblem != null}
              onClick={() => {
                create.reset();
                setDialog('create');
              }}
            />
          </>
        }
      >
        {!hasControllerSetupPage(controller.firmwareVersion) && (
          <Alert variant="warning" className="mb-4">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              {t('localControllers.setup.tooOld', {
                current: controller.firmwareVersion,
                version: CONTROLLER_SETUP_PAGE_VERSION,
              })}
            </AlertDescription>
          </Alert>
        )}
        {setupProblem != null && (
          <Alert variant="warning" className="mb-4">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              {t(`localControllers.setup.problem.${setupProblem}`)}
            </AlertDescription>
          </Alert>
        )}
        <DescriptionList layout="grid" columns={2}>
          <DescriptionItem label={t('localControllers.setup.installedAs')}>
            {t(`localControllers.setup.kind.${controller.installKind ?? 'unknown'}`)}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.setup.platform')}>
            {controller.platform ?? t('common.na')}
          </DescriptionItem>
          <DescriptionItem label={t('localControllers.setup.openCode')}>
            {setupCodeExpiresAt != null
              ? t('localControllers.setup.validUntil', {
                  time: formatDateTime(setupCodeExpiresAt, timezone),
                })
              : t('localControllers.setup.noCode')}
          </DescriptionItem>
          {downloads.length > 0 && (
            <DescriptionItem
              label={t('localControllers.setup.downloads', { version: releaseVersion })}
            >
              <ul className="space-y-1">
                {downloads.map(({ platform, format, url }) => (
                  <li key={url}>
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-link hover:underline"
                    >
                      {t(`localControllers.setup.package.${format}`, {
                        architecture: platform === 'linux-x64' ? 'x64' : 'ARM64',
                      })}
                    </a>
                  </li>
                ))}
              </ul>
            </DescriptionItem>
          )}
        </DescriptionList>
      </TabPanel>

      <ConfirmDialog
        open={dialog === 'create'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={t('localControllers.setup.create')}
        description={t('localControllers.setup.createDescription')}
        confirmLabel={t('localControllers.setup.create')}
        variant="default"
        isPending={create.isPending}
        onConfirm={() => {
          create.mutate();
          return false;
        }}
      >
        {controller.securityProfile === 3 && (
          <Alert variant="warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{t('localControllers.setup.certificateEnds')}</AlertDescription>
          </Alert>
        )}
        <p className="text-sm text-muted-foreground">{t('localControllers.setup.afterTheft')}</p>
        {create.isError && <SaveError error={create.error} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === 'revoke'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={t('localControllers.setup.revoke')}
        description={t('localControllers.setup.revokeDescription')}
        confirmLabel={t('localControllers.setup.revoke')}
        isPending={revoke.isPending}
        onConfirm={() => {
          revoke.mutate();
          return false;
        }}
      >
        {revoke.isError && <SaveError error={revoke.error} />}
      </ConfirmDialog>

      <Dialog
        open={created != null}
        onOpenChange={(open) => {
          if (!open) setCreated(null);
        }}
      >
        <DialogContent className="max-w-[95vw] md:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('localControllers.setup.codeTitle')}</DialogTitle>
            <DialogDescription>
              {t('localControllers.setup.openPage', {
                page: `https://${controller.dnsName}:9443/`,
                version: CONTROLLER_SETUP_PAGE_VERSION,
              })}
              {downloads.length > 0 && ` ${t('localControllers.setup.orCommand')}`}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <Alert variant="warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{t('localControllers.setup.shownOnce')}</AlertDescription>
            </Alert>
            {shown.map(([id, label, value]) => (
              <FormField key={id} id={id} label={label} as="custom">
                <div className="flex gap-2">
                  <Input id={id} value={value} readOnly className="flex-1 font-mono" />
                  <CopyButton value={value} size="icon" />
                </div>
              </FormField>
            ))}
          </div>
          <DialogFooter>
            <Button
              type="button"
              onClick={() => {
                setCreated(null);
              }}
            >
              {t('common.done')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
