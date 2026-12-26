// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TabPanel } from '@/components/ui/tab-panel';
import { TabsContent } from '@/components/ui/tabs';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { SaveError } from '@/components/ui/field-error';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { FreeVendPushResult } from '@/components/site/FreeVendPushResult';
import { InfoNote } from '@/components/ui/info-note';

interface Site {
  id: string;
  freeVendEnabled: boolean;
  freeVendTemplateId21: string | null;
  freeVendTemplateId16: string | null;
  freeVendRestoreTemplateId21?: string | null;
  freeVendRestoreTemplateId16?: string | null;
  /** Present with payments:read. */
  platformFeePercent?: number;
}

export interface SiteFreeVendTabProps {
  site: Site;
  siteId: string;
}

export function SiteFreeVendTab({ site, siteId }: SiteFreeVendTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // Free vend stops payment at the site: the API needs payments:write too.
  const canWriteSite = useHasPermission('sites:write');
  const canWritePayments = useHasPermission('payments:write');
  const canWrite = canWriteSite && canWritePayments;
  // Free vend zeroes the site's platform fee: only an all-site user turns it on while the
  // site has one (the API answers others 403).
  const hasAllSiteAccess = useHasAllSiteAccess();
  const feeBlocksEnable =
    !site.freeVendEnabled && !hasAllSiteAccess && (site.platformFeePercent ?? 0) > 0;
  // Free vend changes what every driver at the site pays: confirm both ways.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const enabling = !site.freeVendEnabled;
  const showDisabledNote =
    !site.freeVendEnabled &&
    (site.freeVendRestoreTemplateId21 != null || site.freeVendRestoreTemplateId16 != null);

  const freeVendMutation = useMutation({
    mutationFn: (enabled: boolean) => api.post(`/v1/sites/${siteId}/free-vend`, { enabled }),
    onSuccess: () => {
      setConfirmOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      void queryClient.invalidateQueries({ queryKey: ['config-template-pushes', 'free-vend'] });
    },
  });

  return (
    <TabsContent value="free-vend">
      <TabPanel
        title={t('sites.freeVend')}
        description={showDisabledNote ? t('sites.freeVendDisabledNote') : undefined}
      >
        {canWrite && feeBlocksEnable && (
          <InfoNote className="mb-3">{t('sites.freeVendPlatformFeeAllSites')}</InfoNote>
        )}
        <SettingToggleRow
          id="sites-free-vend"
          confirm={false}
          label={t('sites.freeVend')}
          description={t('sites.freeVendDescription')}
          checked={site.freeVendEnabled}
          onCheckedChange={() => {
            freeVendMutation.reset();
            setConfirmOpen(true);
          }}
          disabled={!canWrite || feeBlocksEnable || freeVendMutation.isPending}
        />
        <FreeVendPushResult
          enabled={site.freeVendEnabled}
          templates={[
            {
              id: site.freeVendEnabled
                ? site.freeVendTemplateId21
                : site.freeVendRestoreTemplateId21,
              version: '2.x',
            },
            {
              id: site.freeVendEnabled
                ? site.freeVendTemplateId16
                : site.freeVendRestoreTemplateId16,
              version: '1.6',
            },
          ]}
        />
        {freeVendMutation.isError && !confirmOpen && (
          <SaveError error={freeVendMutation.error} className="mt-3" />
        )}
      </TabPanel>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={enabling ? t('sites.enableFreeVend') : t('sites.disableFreeVend')}
        description={
          enabling ? t('sites.confirmEnableFreeVend') : t('sites.confirmDisableFreeVend')
        }
        confirmLabel={enabling ? t('sites.enableFreeVend') : t('sites.disableFreeVend')}
        variant={enabling ? 'destructive' : 'default'}
        isPending={freeVendMutation.isPending}
        onConfirm={() => {
          freeVendMutation.mutate(enabling);
          return false;
        }}
      >
        {freeVendMutation.isError && <SaveError error={freeVendMutation.error} />}
      </ConfirmDialog>

      {site.freeVendTemplateId21 != null && (
        <TabPanel title={t('sites.freeVendOcpp21Template')}>
          <EntityLink
            fallback={null}
            to={`/station-configurations/${site.freeVendTemplateId21}`}
            className="text-link hover:underline text-sm"
          >
            {t('sites.freeVendViewTemplate')}
          </EntityLink>
        </TabPanel>
      )}

      {site.freeVendTemplateId16 != null && (
        <TabPanel title={t('sites.freeVendOcpp16Template')} bodyClassName="space-y-2">
          <EntityLink
            fallback={null}
            to={`/station-configurations/${site.freeVendTemplateId16}`}
            className="text-link hover:underline text-sm"
          >
            {t('sites.freeVendViewTemplate')}
          </EntityLink>
          <p className="text-xs text-muted-foreground mt-2">{t('sites.freeVendOcpp16Note')}</p>
        </TabPanel>
      )}
      {(site.freeVendRestoreTemplateId21 != null || site.freeVendRestoreTemplateId16 != null) && (
        <TabPanel title={t('sites.freeVendRestoreTitle')} bodyClassName="space-y-2">
          <p className="text-xs text-muted-foreground">{t('sites.freeVendRestoreDescription')}</p>
          {(
            [
              ['freeVendOcpp21Template', site.freeVendRestoreTemplateId21],
              ['freeVendOcpp16Template', site.freeVendRestoreTemplateId16],
            ] as const
          ).map(([labelKey, templateId]) =>
            templateId != null ? (
              <div key={labelKey} className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="text-muted-foreground">{t(`sites.${labelKey}`)}</span>
                <EntityLink
                  fallback={null}
                  to={`/station-configurations/${templateId}`}
                  className="text-link hover:underline"
                >
                  {t('sites.freeVendViewTemplate')}
                </EntityLink>
              </div>
            ) : null,
          )}
        </TabPanel>
      )}
    </TabsContent>
  );
}
