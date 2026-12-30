// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CONTROLLER_PACKAGES_VERSION,
  hasControllerPackages,
  isControllerImageReference,
  isControllerReleaseVersion,
  isControllerUpdatePlatform,
} from '@evtivity/lib/local-controller-update';
import { TabPanel } from '@/components/ui/tab-panel';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { SaveError } from '@/components/ui/field-error';
import { SendButton } from '@/components/send-button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { LOCAL_CONTROLLERS_KEY, type LocalControllerDetail } from './local-controller-types';

type CommandDelivery = 'accepted' | 'rejected' | 'unreachable';

interface UpdateForm {
  /** The image by digest, or the release version of a controller installed from a package. */
  target: string;
  installWhileCharging: boolean;
}

const EMPTY_FORM: UpdateForm = {
  target: '',
  installWhileCharging: false,
};

/**
 * The controller's own software and the Update Controller action: an image by
 * digest for a container, a release version for a package on the host. Where the
 * API refuses the update (Windows, macOS) the card says to install the package there.
 */
export function LocalControllerUpdatePanel({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<UpdateForm>(EMPTY_FORM);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const native = controller.installKind === 'native';
  const onHost = native && !isControllerUpdatePlatform(controller.platform);

  const update = useMutation({
    mutationFn: (body: UpdateForm) =>
      api.post<{ delivery: CommandDelivery; requestId: number }>(
        `/v1/local-controllers/${controller.id}/firmware-update`,
        {
          ...(native ? { releaseVersion: body.target } : { imageReference: body.target }),
          installWhileCharging: body.installWhileCharging,
        },
      ),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
      setOpen(false);
      toast({
        title: t(`localControllers.update.${result.delivery}`),
        variant: result.delivery === 'accepted' ? 'success' : 'destructive',
      });
    },
  });

  const errors: Partial<Record<keyof UpdateForm, string>> = {};
  const target = form.target.trim();
  if (target === '') errors.target = t('validation.required');
  else if (native && !isControllerReleaseVersion(target)) {
    errors.target = t('localControllers.update.invalidRelease');
  } else if (native && !hasControllerPackages(target)) {
    errors.target = t('localControllers.update.withoutPackages', {
      version: CONTROLLER_PACKAGES_VERSION,
    });
  } else if (!native && !isControllerImageReference(target)) {
    errors.target = t('localControllers.update.invalidImage');
  }

  const change = (next: Partial<UpdateForm>): void => {
    setForm({ ...form, ...next });
    update.reset();
  };

  return (
    <>
      <TabPanel
        title={t('localControllers.update.title')}
        description={t(
          `localControllers.update.${onHost ? 'descriptionOnHost' : native ? 'descriptionRelease' : 'description'}`,
        )}
        actions={
          onHost ? undefined : (
            <SendButton
              access={['stations:write', 'settings.firmware:write']}
              variant="outline"
              label={t('localControllers.update.action')}
              onClick={() => {
                update.reset();
                setForm({ ...EMPTY_FORM, target: native ? controller.releaseVersion : '' });
                setHasSubmitted(false);
                setOpen(true);
              }}
            />
          )
        }
      >
        <DescriptionList layout="grid" columns={2}>
          <DescriptionItem label={t('localControllers.update.currentVersion')}>
            {controller.firmwareVersion ?? t('common.na')}
          </DescriptionItem>
        </DescriptionList>
      </TabPanel>

      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('localControllers.update.dialogTitle')}
        description={t(
          `localControllers.update.${native ? 'dialogDescriptionRelease' : 'dialogDescription'}`,
        )}
        confirmLabel={t('localControllers.update.action')}
        variant="default"
        isPending={update.isPending}
        asForm
        onConfirm={() => {
          setHasSubmitted(true);
          if (Object.keys(errors).length === 0) update.mutate({ ...form, target });
          return false;
        }}
      >
        <div className="space-y-4">
          <FormField
            id="lc-update-image"
            label={t(`localControllers.update.${native ? 'releaseVersion' : 'imageReference'}`)}
            help={t(
              `localControllers.update.${native ? 'releaseVersionHelp' : 'imageReferenceHelp'}`,
            )}
            error={hasSubmitted ? errors.target : undefined}
          >
            <Input
              id="lc-update-image"
              value={form.target}
              spellCheck={false}
              onChange={(e) => {
                change({ target: e.target.value });
              }}
              invalid={hasSubmitted && errors.target != null}
            />
          </FormField>
          <CheckboxField
            id="lc-update-install-while-charging"
            label={t('localControllers.update.installWhileCharging')}
            help={t('localControllers.update.installWhileChargingHelp')}
            checked={form.installWhileCharging}
            onChange={(e) => {
              change({ installWhileCharging: e.target.checked });
            }}
          />
          {update.isError && <SaveError error={update.error} />}
        </div>
      </ConfirmDialog>
    </>
  );
}
