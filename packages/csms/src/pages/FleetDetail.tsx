// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { FleetDetailsTab } from '@/components/fleet/FleetDetailsTab';
import { FleetSessionsTab } from '@/components/fleet/FleetSessionsTab';
import { FleetStationsTab } from '@/components/fleet/FleetStationsTab';
import { FleetVehiclesTab } from '@/components/fleet/FleetVehiclesTab';
import { fleetMembersManageable } from '@/components/fleet/use-fleet-member-add';
import { FleetDeparturesTab } from '@/components/fleet/FleetDeparturesTab';
import { FleetDriversTab } from '@/components/fleet/FleetDriversTab';
import { FleetPricingTab } from '@/components/fleet/FleetPricingTab';
import { FleetReservationsTab } from '@/components/fleet/FleetReservationsTab';
import { FleetBillingTab } from '@/components/fleet/FleetBillingTab';
import { FleetBillingProfileCard } from '@/components/fleet/FleetBillingProfileCard';
import type { FleetBillingProfile } from '@/components/fleet/FleetBillingProfileCard';
import { FleetCreditLimitCard } from '@/components/fleet/FleetCreditLimitCard';
import { FleetUsageLimitsCard } from '@/components/fleet/FleetUsageLimitsCard';
import {
  FleetInvoiceListCard,
  FleetUnbilledSessionsCard,
} from '@/components/fleet/FleetInvoicesCard';
import { FleetCardsTab } from '@/components/fleet/FleetCardsTab';
import { FleetManagersTab } from '@/components/fleet/FleetManagersTab';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission, useIsFleetUser } from '@/lib/auth';
import { LoadingLogo } from '@/components/loading-logo';

interface Fleet extends Partial<FleetBillingProfile> {
  id: string;
  name: string;
  description: string | null;
  accountBillingEnabled?: boolean;
  accountInvoiceRecipient?: 'fleet' | 'member';
  hasPricingGroup?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** The Billing sub-tab (`?sub=`) belongs to the Billing tab: another tab drops it. */
const FLEET_TAB_CLEARS = ['sub'];

export function FleetDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const canReadAudit = useHasPermission('audit:read');
  // The bulk reservation list needs reservations:read (the API answers 403 without it).
  const canReadReservations = useHasPermission('reservations:read');
  // Fleet billing and invoices are company-wide: the API answers 404 to a site-restricted user.
  const hasAllSiteAccess = useHasAllSiteAccess();
  // The credit limit is money: its GET needs payments:read.
  const canReadPayments = useHasPermission('payments:read');
  const canReadCards = useHasPermission('fleetCards:read');
  // A fleet user who manages the billing profile (fleetBilling:write implies read).
  const canReadProfile = useHasPermission('fleetBilling:read');
  // Fleet users are company-wide accounts: only all-site admins who read users see them.
  const canReadUsers = useHasPermission('users:read');
  // A fleet user reads its fleet only: no stations, departures, pricing, reservations or history.
  const isFleetUser = useIsFleetUser();
  const featureFlags = useFeatureFlags();
  const fleetsOn = featureFlags.isLoaded && featureFlags.flags.fleetEnabled;
  const canReadInvoices = useHasPermission('invoices:read');
  const [activeTab, setActiveTab] = useTab('details', 'tab', FLEET_TAB_CLEARS);
  // Billing groups its cards by function in sub-tabs (`?tab=billing&sub=<id>`).
  const [billingSubTab, setBillingSubTab] = useTab('settings', 'sub');

  const {
    data: fleet,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['fleets', id],
    queryFn: () => api.get<Fleet>(`/v1/fleets/${id ?? ''}`),
    enabled: id != null,
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (fleet == null) {
    return (
      <DetailLoadError backTo="/fleets" title={t('fleets.title')} error={error} onRetry={refetch} />
    );
  }

  const fleetId = id ?? '';
  // A site-restricted user changes the members only of a fleet with no
  // pricing group and no account billing (the API answers 404 otherwise).
  const canManageMembers = fleetMembersManageable(fleet, { isFleetUser, hasAllSiteAccess });
  const showOperatorTabs = !isFleetUser;
  const showBilling = isFleetUser ? canReadPayments || canReadProfile : hasAllSiteAccess;
  // A fleet user reads the account billing, credit limit and invoices only with payments:read.
  const showBillingMoney = !isFleetUser || canReadPayments;
  // Fleet managers exist only while Fleets is on (known to be on, not assumed while loading).
  const showManagers = !isFleetUser && hasAllSiteAccess && canReadUsers && fleetsOn;
  // Unbilled Sessions and Invoices read the fleet's invoices (invoices:read).
  const showInvoiceTabs = showBillingMoney && canReadInvoices;

  return (
    <DetailPage
      backTo="/fleets"
      title={fleet.name}
      subtitle={<CopyableId id={fleet.id} />}
      nav={<EntityNavButtons resource="fleets" basePath="/fleets" currentId={id} />}
    >
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="sessions">{t('sessions.title')}</TabsTrigger>
          {showOperatorTabs && <TabsTrigger value="stations">{t('fleets.stations')}</TabsTrigger>}
          <TabsTrigger value="vehicles">{t('fleets.vehicles')}</TabsTrigger>
          {showOperatorTabs && (
            <TabsTrigger value="departures">{t('fleets.departures.title')}</TabsTrigger>
          )}
          <TabsTrigger value="drivers">{t('fleets.drivers')}</TabsTrigger>
          {showManagers && <TabsTrigger value="managers">{t('fleets.managers.title')}</TabsTrigger>}
          {showOperatorTabs && <TabsTrigger value="pricing">{t('fleets.pricing')}</TabsTrigger>}
          {canReadCards && <TabsTrigger value="cards">{t('fleets.cards.title')}</TabsTrigger>}
          {showBilling && <TabsTrigger value="billing">{t('fleets.billingTab')}</TabsTrigger>}
          {showOperatorTabs && canReadReservations && (
            <TabsTrigger value="reservations">{t('fleets.bulkReservations')}</TabsTrigger>
          )}
          {showOperatorTabs && canReadAudit && (
            <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="details">
          <FleetDetailsTab fleetId={fleetId} fleet={fleet} />
        </TabsContent>

        <TabsContent value="sessions">
          <FleetSessionsTab fleetId={fleetId} />
        </TabsContent>

        {showOperatorTabs && (
          <TabsContent value="stations">
            <FleetStationsTab fleetId={fleetId} />
          </TabsContent>
        )}

        <TabsContent value="vehicles">
          <FleetVehiclesTab
            fleetId={fleetId}
            canManageMembers={canManageMembers}
            accountBillingEnabled={fleet.accountBillingEnabled === true}
          />
        </TabsContent>

        {showOperatorTabs && (
          <TabsContent value="departures">
            <FleetDeparturesTab fleetId={fleetId} />
          </TabsContent>
        )}

        <TabsContent value="drivers">
          <FleetDriversTab
            fleetId={fleetId}
            accountBillingEnabled={fleet.accountBillingEnabled === true}
            canManageMembers={canManageMembers}
          />
        </TabsContent>

        {showOperatorTabs && (
          <TabsContent value="pricing">
            <FleetPricingTab fleetId={fleetId} />
          </TabsContent>
        )}

        {canReadCards && (
          <TabsContent value="cards">
            <FleetCardsTab fleetId={fleetId} />
          </TabsContent>
        )}

        {showBilling && (
          <TabsContent value="billing">
            <Tabs value={billingSubTab} onValueChange={setBillingSubTab}>
              <TabsList>
                <TabsTrigger value="settings">{t('fleets.billingTabs.settings')}</TabsTrigger>
                {showInvoiceTabs && (
                  <TabsTrigger value="unbilled">{t('fleets.invoices.unbilledTitle')}</TabsTrigger>
                )}
                {showInvoiceTabs && (
                  <TabsTrigger value="invoices">{t('fleets.billingTabs.invoices')}</TabsTrigger>
                )}
                <TabsTrigger value="usage-limits">{t('fleets.usageLimits.title')}</TabsTrigger>
              </TabsList>
              <TabsContent value="settings">
                {showBillingMoney && <FleetBillingTab fleet={fleet} readOnly={isFleetUser} />}
                {(!isFleetUser || canReadProfile) && (
                  <FleetBillingProfileCard fleet={fleet} managerMode={isFleetUser} />
                )}
                {canReadPayments && <FleetCreditLimitCard fleetId={fleetId} />}
              </TabsContent>
              {showInvoiceTabs && (
                <TabsContent value="unbilled">
                  <FleetUnbilledSessionsCard
                    fleetId={fleetId}
                    recipient={fleet.accountInvoiceRecipient}
                  />
                </TabsContent>
              )}
              {showInvoiceTabs && (
                <TabsContent value="invoices">
                  <FleetInvoiceListCard fleetId={fleetId} />
                </TabsContent>
              )}
              <TabsContent value="usage-limits">
                <FleetUsageLimitsCard fleetId={fleetId} />
              </TabsContent>
            </Tabs>
          </TabsContent>
        )}

        {showManagers && (
          <TabsContent value="managers">
            <FleetManagersTab fleetId={fleetId} />
          </TabsContent>
        )}

        {showOperatorTabs && canReadReservations && (
          <TabsContent value="reservations">
            <FleetReservationsTab fleetId={fleetId} />
          </TabsContent>
        )}

        {showOperatorTabs && canReadAudit && (
          <TabsContent value="history">
            <EntityHistoryTab entityType="fleet" entityId={fleetId} />
          </TabsContent>
        )}
      </Tabs>
    </DetailPage>
  );
}
