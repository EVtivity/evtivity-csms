// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { EntityLink } from '@/components/entity-link';
import { Trans, useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';

interface FleetRef {
  id: string;
  name: string;
}

/** How the driver's new sessions are paid, from GET /v1/drivers/:id. */
export interface DriverBilling {
  mode: 'card' | 'account';
  billingFleet: FleetRef | null;
  pricingFleet: FleetRef | null;
  /** driver: a driver pricing group overrides fleet pricing; fleet: pricingFleet prices. */
  pricingSource?: 'driver' | 'fleet' | null;
  pricingGroup?: FleetRef | null;
  /** On account: the billing fleet invoices the fleet (`fleet`) or this driver (`member`). */
  invoicedTo?: 'fleet' | 'member' | null;
}

export interface DriverBillingCardProps {
  billing: DriverBilling | undefined;
}

function FleetLink({ fleet, none }: { fleet: FleetRef | null; none: string }): React.JSX.Element {
  if (fleet == null) return <span className="text-muted-foreground">{none}</span>;
  return (
    <EntityLink to={`/fleets/${fleet.id}`} className="text-link hover:underline">
      {fleet.name}
    </EntityLink>
  );
}

/** Takes the group as a value: a name inside the text of `Trans` would be read as markup. */
function PricingGroupLink({ group }: { group: FleetRef | null }): React.JSX.Element | null {
  if (group == null) return null;
  return (
    <EntityLink to={`/pricing/${group.id}`} className="text-link hover:underline">
      {group.name}
    </EntityLink>
  );
}

/** The billing mode with the billing fleet and the pricing fleet, which can differ. */
export function DriverBillingCard({ billing }: DriverBillingCardProps): React.JSX.Element | null {
  const { t } = useTranslation();
  if (billing == null) return null;
  const onAccount = billing.mode === 'account';
  const invoicedToMember = onAccount && billing.invoicedTo === 'member';
  return (
    <TabPanel
      data-testid="driver-billing"
      title={t('drivers.billing.title')}
      bodyClassName="space-y-3 text-sm"
    >
      <DescriptionList layout="grid" columns={3}>
        <DescriptionItem label={t('drivers.billing.mode')} valueClassName="font-normal">
          <Badge variant={onAccount ? 'info' : 'outline'}>
            {onAccount ? t('drivers.billing.modeAccount') : t('drivers.billing.modeCard')}
          </Badge>
        </DescriptionItem>
        <DescriptionItem label={t('drivers.billing.billingFleet')}>
          <FleetLink fleet={billing.billingFleet} none={t('drivers.billing.none')} />
        </DescriptionItem>
        <DescriptionItem label={t('drivers.billing.pricingFleet')}>
          {billing.pricingSource === 'driver' ? (
            <span data-testid="driver-pricing-override">
              <Trans
                i18nKey="drivers.billing.pricingDriverGroup"
                components={{ group: <PricingGroupLink group={billing.pricingGroup ?? null} /> }}
              />
            </span>
          ) : (
            <FleetLink fleet={billing.pricingFleet} none={t('drivers.billing.none')} />
          )}
        </DescriptionItem>
        {onAccount && (
          <DescriptionItem label={t('drivers.billing.invoicedTo')} valueTestId="driver-invoiced-to">
            {invoicedToMember
              ? t('drivers.billing.invoicedToMember')
              : t('drivers.billing.invoicedToFleet')}
          </DescriptionItem>
        )}
      </DescriptionList>
      <p className="text-muted-foreground">
        {invoicedToMember
          ? t('drivers.billing.helpAccountMember')
          : onAccount
            ? t('drivers.billing.helpAccount')
            : t('drivers.billing.helpCard')}
      </p>
    </TabPanel>
  );
}
