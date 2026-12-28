// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isCentsField } from '@/lib/audit-diff';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import { Info } from 'lucide-react';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { formatSettingValue, hasSettingLabel, settingLabel } from '@/lib/setting-labels';
import { useTab } from '@/hooks/use-tab';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { SystemInfoDialog } from '@/components/SystemInfoDialog';
import { api } from '@/lib/api';
import { useQrIcon } from '@/hooks/use-qr-icon';
import type { Permission } from '@evtivity/lib/permissions';
import { useAuth, hasPermissionCheck, useHasAllSiteAccess, useIsFleetUser } from '@/lib/auth';
import { LoadedSettings } from '@/components/settings/LoadedSettings';
import { CompanySettings } from '@/components/settings/CompanySettings';
import { SmartChargingDefaultsSettings } from '@/components/settings/SmartChargingDefaultsSettings';
import { PdfBrandingSettings } from '@/components/settings/PdfBrandingSettings';
import { ListPageSizeSettings } from '@/components/settings/ListPageSizeSettings';
import { UpdateCheckSettings } from '@/components/settings/UpdateCheckSettings';
import { MarketingSettings } from '@/components/settings/MarketingSettings';
import { LegalDocumentsSettings } from '@/components/settings/LegalDocumentsSettings';
import { NotificationSettings } from '@/components/settings/NotificationSettings';
import { SustainabilitySettings } from '@/components/settings/SustainabilitySettings';
import { PaymentSettings } from '@/components/settings/PaymentSettings';
import { IntegrationsSettings } from '@/components/settings/IntegrationsSettings';
import { SecurityRecaptchaSettings } from '@/components/settings/SecurityRecaptchaSettings';
import {
  SecurityMfaSettings,
  type SecuritySettingsResponse,
} from '@/components/settings/SecurityMfaSettings';
import { SecuritySsoSettings } from '@/components/settings/SecuritySsoSettings';
import { SecurityPasswordSessionSettings } from '@/components/settings/SecurityPasswordSessionSettings';
import { ApiKeysSettings } from '@/components/settings/ApiKeysSettings';
import { AiSettings } from '@/components/settings/AiSettings';
import { DataRetentionSettings } from '@/components/settings/DataRetentionSettings';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { stationMessageStateLabel } from '@/components/settings/StationMessageSettings';
import { auditEntityLabel } from '@/lib/audit-labels';
import { legalAuditField, legalDocumentNameOfKey } from '@/lib/legal-documents';
import type { LegalDocumentNames } from '@evtivity/lib/legal-documents';
import { FirmwareCampaigns } from '@/pages/FirmwareCampaigns';
import { ConfigTemplates } from '@/pages/ConfigTemplates';
import { SmartChargingTemplates } from '@/pages/SmartChargingTemplates';
import { Conformance } from '@/pages/Conformance';

/** Maps tab value -> required permission */
// Several tabs share settings.system. Typed as Permission so a tab cannot name a permission
// the catalog does not hold.
const TAB_PERMISSIONS: Record<string, Permission> = {
  company: 'settings.system:read',
  marketing: 'settings.system:read',
  content: 'legalDocuments:read',
  notification: 'settings.notification:read',
  sustainability: 'settings.system:read',
  payment: 'settings.payment:read',
  integrations: 'settings.integrations:read',
  security: 'settings.security:read',
  apiKeys: 'settings.apiKeys:read',
  firmware: 'settings.firmware:read',
  configuration: 'settings.stationConfig:read',
  'smart-charging': 'settings.smartCharging:read',
  ai: 'settings.ai:read',
  dataRetention: 'settings.system:read',
  system: 'settings.system:read',
  conformance: 'settings.conformance:read',
  history: 'audit:read',
};

/** The one tab a fleet user sees: its own API keys. */
const FLEET_USER_TABS = new Set(['apiKeys']);

/**
 * Tabs of company-wide configuration: their routes answer 404 to a user
 * without access to every site (features/site-access-control.md). A
 * site-restricted user keeps payment (site configs, prepaid and invoice
 * settings), API keys, firmware, station configurations, smart charging and
 * conformance.
 */
const ALL_SITE_TABS = new Set([
  'company',
  'marketing',
  'content',
  'notification',
  'sustainability',
  'integrations',
  'security',
  'ai',
  'dataRetention',
  'system',
  'history',
]);

export function Settings(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const permissions = useAuth((s) => s.permissions);
  const { currency: companyCurrency } = useCompanyCurrency();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const isFleetUser = useIsFleetUser();
  const [showSystemInfo, setShowSystemInfo] = useState(false);
  // `GET /v1/settings` answers only with settings.system:read.
  const canReadSystem = !isFleetUser && hasPermissionCheck(permissions, 'settings.system:read');

  const {
    data: settings,
    isLoadingError: settingsFailed,
    refetch: refetchSettings,
  } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<Record<string, unknown>>('/v1/settings'),
    enabled: canReadSystem,
  });

  const canReadSecurity =
    hasAllSiteAccess && hasPermissionCheck(permissions, 'settings.security:read');
  const {
    data: securitySettings,
    isLoadingError: securitySettingsFailed,
    refetch: refetchSecuritySettings,
  } = useQuery({
    queryKey: ['security-settings'],
    queryFn: () => api.get<SecuritySettingsResponse>('/v1/security/settings'),
    enabled: canReadSecurity,
  });
  const canWriteSecurity = hasPermissionCheck(permissions, 'settings.security:write');

  const settingsLoad = {
    settings,
    loadFailed: settingsFailed || !canReadSystem,
    onRetry: () => {
      void refetchSettings();
    },
  };
  const securityLoad = {
    settings: securitySettings,
    loadFailed: securitySettingsFailed,
    onRetry: () => {
      void refetchSecuritySettings();
    },
  };

  const { svgDataUri } = useQrIcon();

  const hasIcon = settings != null && typeof settings['company.qrCodeIcon'] === 'string';

  const visibleTabs = useMemo(() => {
    return Object.entries(TAB_PERMISSIONS)
      .filter(([, perm]) => hasPermissionCheck(permissions, perm))
      .filter(([tab]) => hasAllSiteAccess || !ALL_SITE_TABS.has(tab))
      .filter(([tab]) => !isFleetUser || FLEET_USER_TABS.has(tab))
      .map(([tab]) => tab);
  }, [permissions, hasAllSiteAccess, isFleetUser]);

  const [securitySubTab, setSecuritySubTab] = useTab('recaptcha', 'sub');

  const defaultTab = visibleTabs[0] ?? 'company';
  const [activeTab, setActiveTab] = useTab(defaultTab, 'tab', ['sub']);

  const tabVisible = (tab: string): boolean => visibleTabs.includes(tab);

  // A fleet user without its API key permission has no Settings tab at all.
  if (isFleetUser && visibleTabs.length === 0) return <Navigate to="/fleets" replace />;

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('settings.title')}
        subtitle={t(isFleetUser ? 'settings.subtitleFleetUser' : 'settings.subtitle')}
        actions={
          hasAllSiteAccess ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setShowSystemInfo(true);
              }}
            >
              <Info className="mr-2 h-4 w-4" />
              {t('systemInfo.button')}
            </Button>
          ) : null
        }
      />
      {hasAllSiteAccess && (
        <SystemInfoDialog open={showSystemInfo} onOpenChange={setShowSystemInfo} />
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          {tabVisible('company') && (
            <TabsTrigger value="company">{t('settings.companyInfo')}</TabsTrigger>
          )}
          {tabVisible('marketing') && (
            <TabsTrigger value="marketing">{t('settings.marketing')}</TabsTrigger>
          )}
          {tabVisible('content') && (
            <TabsTrigger value="content">{t('legalDocuments.tab')}</TabsTrigger>
          )}
          {tabVisible('notification') && (
            <TabsTrigger value="notification">{t('settings.notification')}</TabsTrigger>
          )}
          {tabVisible('sustainability') && (
            <TabsTrigger value="sustainability">{t('settings.sustainability')}</TabsTrigger>
          )}
          {tabVisible('payment') && (
            <TabsTrigger value="payment">{t('settings.payment')}</TabsTrigger>
          )}
          {tabVisible('integrations') && (
            <TabsTrigger value="integrations">{t('settings.integrations')}</TabsTrigger>
          )}
          {tabVisible('security') && (
            <TabsTrigger value="security">{t('settings.security')}</TabsTrigger>
          )}
          {tabVisible('apiKeys') && (
            <TabsTrigger value="apiKeys">{t('settings.apiKeys')}</TabsTrigger>
          )}
          {tabVisible('firmware') && (
            <TabsTrigger value="firmware">{t('settings.firmware')}</TabsTrigger>
          )}
          {tabVisible('configuration') && (
            <TabsTrigger value="configuration">{t('settings.stationConfigurations')}</TabsTrigger>
          )}
          {tabVisible('smart-charging') && (
            <TabsTrigger value="smart-charging">{t('settings.smartCharging')}</TabsTrigger>
          )}
          {tabVisible('ai') && <TabsTrigger value="ai">{t('settings.chatbotAi')}</TabsTrigger>}
          {tabVisible('dataRetention') && (
            <TabsTrigger value="dataRetention">{t('settings.dataRetention.tab')}</TabsTrigger>
          )}
          {tabVisible('system') && (
            <TabsTrigger value="system">{t('settings.systemTab')}</TabsTrigger>
          )}
          {tabVisible('conformance') && (
            <TabsTrigger value="conformance">{t('settings.conformance')}</TabsTrigger>
          )}
          {tabVisible('history') && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        {tabVisible('company') && (
          <TabsContent value="company" className="space-y-6">
            <LoadedSettings {...settingsLoad}>
              {(settings) => (
                <>
                  <CompanySettings settings={settings} svgDataUri={svgDataUri} hasIcon={hasIcon} />
                  <PdfBrandingSettings settings={settings} />
                </>
              )}
            </LoadedSettings>
          </TabsContent>
        )}

        {tabVisible('marketing') && (
          <TabsContent value="marketing">
            <LoadedSettings {...settingsLoad}>
              {(settings) => <MarketingSettings settings={settings} />}
            </LoadedSettings>
          </TabsContent>
        )}

        {tabVisible('content') && (
          <TabsContent value="content">
            <LegalDocumentsSettings />
          </TabsContent>
        )}

        {tabVisible('notification') && (
          <TabsContent value="notification">
            <LoadedSettings {...settingsLoad}>
              {(settings) => <NotificationSettings settings={settings} />}
            </LoadedSettings>
          </TabsContent>
        )}

        {tabVisible('sustainability') && (
          <TabsContent value="sustainability">
            <LoadedSettings {...settingsLoad}>
              {(settings) => <SustainabilitySettings settings={settings} />}
            </LoadedSettings>
          </TabsContent>
        )}

        {tabVisible('payment') && (
          <TabsContent value="payment">
            {/* The payment provider tabs read their own routes; only the tabs with company
                settings wait for them, and those need settings.system:read. */}
            {canReadSystem ? (
              <LoadedSettings {...settingsLoad}>
                {(settings) => <PaymentSettings settings={settings} />}
              </LoadedSettings>
            ) : (
              <PaymentSettings />
            )}
          </TabsContent>
        )}

        {tabVisible('integrations') && (
          <TabsContent value="integrations">
            <LoadedSettings {...settingsLoad}>
              {(settings) => <IntegrationsSettings settings={settings} />}
            </LoadedSettings>
          </TabsContent>
        )}

        {tabVisible('security') && (
          <TabsContent value="security">
            <Tabs value={securitySubTab} onValueChange={setSecuritySubTab}>
              <TabsList>
                <TabsTrigger value="recaptcha">{t('settings.recaptcha')}</TabsTrigger>
                <TabsTrigger value="mfa">{t('settings.mfa')}</TabsTrigger>
                <TabsTrigger value="sso">{t('settings.sso')}</TabsTrigger>
                <TabsTrigger value="passwords">{t('settings.passwordSessions.tab')}</TabsTrigger>
              </TabsList>
              <TabsContent value="recaptcha" className="mt-4">
                <LoadedSettings {...securityLoad}>
                  {(settings) => <SecurityRecaptchaSettings settings={settings} />}
                </LoadedSettings>
              </TabsContent>
              <TabsContent value="mfa" className="mt-4">
                <SecurityMfaSettings
                  settings={securitySettings}
                  canWrite={canWriteSecurity}
                  loadFailed={securitySettingsFailed}
                  onRetry={() => {
                    void refetchSecuritySettings();
                  }}
                />
              </TabsContent>
              <TabsContent value="sso" className="mt-4">
                <LoadedSettings {...securityLoad}>
                  {(settings) => <SecuritySsoSettings settings={settings} />}
                </LoadedSettings>
              </TabsContent>
              <TabsContent value="passwords" className="mt-4">
                <SecurityPasswordSessionSettings
                  settings={securitySettings}
                  canWrite={canWriteSecurity}
                  loadFailed={securitySettingsFailed}
                  onRetry={() => {
                    void refetchSecuritySettings();
                  }}
                />
              </TabsContent>
            </Tabs>
          </TabsContent>
        )}

        {tabVisible('apiKeys') && (
          <TabsContent value="apiKeys">
            <ApiKeysSettings />
          </TabsContent>
        )}

        {tabVisible('firmware') && (
          <TabsContent value="firmware">
            <FirmwareCampaigns embedded />
          </TabsContent>
        )}

        {tabVisible('configuration') && (
          <TabsContent value="configuration">
            <ConfigTemplates embedded />
          </TabsContent>
        )}

        {tabVisible('smart-charging') && (
          <TabsContent value="smart-charging" className="space-y-6">
            <LoadedSettings {...settingsLoad}>
              {(settings) => <SmartChargingDefaultsSettings settings={settings} />}
            </LoadedSettings>
            <SmartChargingTemplates embedded />
          </TabsContent>
        )}

        {tabVisible('ai') && (
          <TabsContent value="ai">
            <LoadedSettings {...settingsLoad}>
              {(settings) => <AiSettings settings={settings} />}
            </LoadedSettings>
          </TabsContent>
        )}

        {tabVisible('dataRetention') && (
          <TabsContent value="dataRetention">
            <DataRetentionSettings
              canWrite={hasPermissionCheck(permissions, 'settings.system:write')}
            />
          </TabsContent>
        )}

        {tabVisible('system') && (
          <TabsContent value="system" className="space-y-6">
            <LoadedSettings {...settingsLoad}>
              {(settings) => (
                <>
                  <ListPageSizeSettings
                    settings={settings}
                    canWrite={hasPermissionCheck(permissions, 'settings.system:write')}
                  />
                  <UpdateCheckSettings
                    settings={settings}
                    canWrite={hasPermissionCheck(permissions, 'settings.system:write')}
                  />
                </>
              )}
            </LoadedSettings>
          </TabsContent>
        )}

        {tabVisible('conformance') && (
          <TabsContent value="conformance">
            <Conformance embedded />
          </TabsContent>
        )}

        {tabVisible('history') && (
          <TabsContent value="history">
            <EntityHistoryTab
              entityType="setting"
              entityId={null}
              relatedEntityTypes={['station_message_template', 'legal_document']}
              extraColumns={[
                {
                  header: t('audit.settingKey'),
                  className: 'text-sm font-medium',
                  render: (row) => {
                    if (row.entityType === 'legal_document') {
                      // The names a create or rename row carries, else the key.
                      const names =
                        (row.after as { names?: LegalDocumentNames } | null)?.names ??
                        (row.before as { names?: LegalDocumentNames } | null)?.names;
                      return `${auditEntityLabel(t, row.entityType)}: ${legalDocumentNameOfKey(
                        row.entityIdSnapshot,
                        i18n.language,
                        names,
                      )}`;
                    }
                    if (row.entityType === 'station_message_template') {
                      const language = (row.after as { language?: string } | null)?.language;
                      return `${auditEntityLabel(t, row.entityType)}: ${stationMessageStateLabel(t, row.entityIdSnapshot)}${language != null ? ` (${language})` : ''}`;
                    }
                    const after = row.after as { key?: string } | null;
                    const before = row.before as { key?: string } | null;
                    const key = after?.key ?? before?.key ?? row.entityIdSnapshot;
                    return hasSettingLabel(key) ? (
                      <>
                        {settingLabel(key, t)}
                        <span className="block text-xs font-normal text-muted-foreground">
                          {key}
                        </span>
                      </>
                    ) : (
                      key
                    );
                  },
                },
                {
                  header: t('audit.change'),
                  className: 'text-xs',
                  render: (row) => {
                    // A setting row holds `value`, a station message template row `body`,
                    // a legal document row the requirement, the version number or the draft languages.
                    const field =
                      row.entityType === 'station_message_template'
                        ? 'body'
                        : row.entityType === 'legal_document'
                          ? legalAuditField(row.action)
                          : 'value';
                    const before = row.before as Record<string, unknown> | null;
                    const after = row.after as Record<string, unknown> | null;
                    const key = after?.['key'] ?? before?.['key'] ?? row.entityIdSnapshot;
                    const money =
                      typeof key === 'string' && isCentsField(key) ? companyCurrency : null;
                    return (
                      <span className="font-mono">
                        <span className="text-muted-foreground">
                          {formatSettingValue(before?.[field], money)}
                        </span>
                        <span className="mx-2 text-muted-foreground">{'→'}</span>
                        <span>{formatSettingValue(after?.[field], money)}</span>
                      </span>
                    );
                  },
                },
              ]}
            />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
