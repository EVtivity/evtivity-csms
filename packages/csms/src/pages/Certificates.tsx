// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { CaCertificatesTab } from '@/components/certificates/CaCertificatesTab';
import { CsrRequests, CsrRequestsTab } from '@/components/certificates/CsrRequestsTab';
import { StationCertificatesTab } from '@/components/certificates/StationCertificatesTab';
import { BatchesTab } from '@/components/charger-certificates/BatchesTab';
import { DevicesTab } from '@/components/charger-certificates/DevicesTab';
import { useChargerCertificateReadiness } from '@/components/charger-certificates/ReadinessChecks';
import { WaitingRequestsNotice } from '@/components/charger-certificates/WaitingRequestsNotice';
import { LoadingLogo } from '@/components/loading-logo';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useTab } from '@/hooks/use-tab';
import { useHasPermission } from '@/lib/auth';

/** The three Plug and Charge tables. Links from before they shared a tab name one of them. */
const PNC_TABS = ['ca', 'station', 'csr'];

/**
 * The certificates chargers and Local Controllers sign in with, and, while Plug and Charge is on,
 * its certificates.
 */
export function Certificates(): React.JSX.Element {
  const { t } = useTranslation();
  const [tab, setTab] = useTab('devices', 'tab', ['status', 'siteId']);
  const canReadAudit = useHasPermission('audit:read');
  const signsByHand = useChargerCertificateReadiness().data?.signsByHand === true;
  const {
    flags: { pncEnabled },
    isLoading,
  } = useFeatureFlags();

  if (isLoading) return <LoadingLogo />;
  const isPnc = PNC_TABS.includes(tab);
  // The Plug and Charge routes answer 403 while the feature is off, so an old link opens the list.
  const shown = isPnc ? (pncEnabled ? 'pnc' : 'devices') : tab;

  return (
    <div>
      <div className="mb-6">
        <ListPageHeader
          title={t('pnc.certificates')}
          subtitle={t('chargerCertificates.pageSubtitle')}
        />
      </div>
      {signsByHand && shown !== 'requests' && <WaitingRequestsNotice />}
      <Tabs
        value={shown}
        onValueChange={(next) => {
          setTab(next === 'pnc' ? 'ca' : next);
        }}
      >
        <TabsList>
          <TabsTrigger value="devices">{t('chargerCertificates.devicesTab')}</TabsTrigger>
          <TabsTrigger value="batches">{t('chargerCertificates.batchesTab')}</TabsTrigger>
          {(signsByHand || tab === 'requests') && (
            <TabsTrigger value="requests">{t('chargerCertificates.requestsTab')}</TabsTrigger>
          )}
          {pncEnabled && (
            <TabsTrigger value="pnc">{t('chargerCertificates.plugAndChargeTab')}</TabsTrigger>
          )}
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>
        <TabsContent value="devices">
          <DevicesTab />
        </TabsContent>
        <TabsContent value="batches">
          <BatchesTab />
        </TabsContent>
        <TabsContent value="requests">
          <CsrRequests chargersOnly />
        </TabsContent>
        {pncEnabled && (
          <TabsContent value="pnc">
            <Tabs value={isPnc ? tab : 'ca'} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="ca">{t('pnc.caCertificates')}</TabsTrigger>
                <TabsTrigger value="station">{t('pnc.stationCertificates')}</TabsTrigger>
                <TabsTrigger value="csr">{t('pnc.csrRequests')}</TabsTrigger>
              </TabsList>
              <CaCertificatesTab />
              <StationCertificatesTab />
              <CsrRequestsTab />
            </Tabs>
          </TabsContent>
        )}
        <TabsContent value="history">
          <EntityHistoryTab entityType="certificate" entityId={null} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
