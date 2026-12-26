// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { TabPanel } from '@/components/ui/tab-panel';
import { formatCents, formatTaxPercent } from '@/lib/formatting';

/** What a session cost is made of (`cost` of GET /v1/sessions/:id), as stored with the session. */
export interface SessionCost {
  totalCents: number | null;
  netCents: number | null;
  taxLines: { taxRate: number; taxCents: number }[];
  costLines?:
    | { part: 'energy' | 'time' | 'session' | 'idle' | 'reservation'; grossCents: number }[]
    | null;
  /** The cost ends at a limit, so the parts add up to more. */
  limitCapped?: boolean;
  tariffs: { id: string; name: string; pricingGroupId: string; pricingGroupName: string }[];
}

/**
 * The Cost card of a session: the tariffs that priced it, each billed part with its tax, the
 * tax by rate and the total. Every amount comes from the API; nothing is calculated here.
 */
export function SessionCostCard({
  cost,
  currency,
  active,
}: {
  cost: SessionCost;
  currency: string;
  active: boolean;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (cost.totalCents == null) return null;
  const lines = cost.costLines ?? null;
  return (
    <TabPanel title={t('sessionCost.title')}>
      <div className="space-y-4" data-testid="session-cost-card">
        <DescriptionList layout="rows" className="max-w-md">
          {cost.tariffs.length > 0 && (
            <DescriptionItem label={t('sessionCost.tariff')} align="end">
              {cost.tariffs.map((tariff) => (
                <div key={tariff.id}>
                  <EntityLink
                    to={`/pricing/${tariff.pricingGroupId}/tariffs/${tariff.id}`}
                    className="text-link hover:underline"
                  >
                    {t('sessionCost.tariffOfGroup', {
                      group: tariff.pricingGroupName,
                      tariff: tariff.name,
                    })}
                  </EntityLink>
                </div>
              ))}
            </DescriptionItem>
          )}
          {lines?.map((line) => (
            <DescriptionItem
              key={line.part}
              label={t(`sessionCost.parts.${line.part}`)}
              align="end"
              testId={`session-cost-${line.part}`}
            >
              {formatCents(line.grossCents, currency)}
            </DescriptionItem>
          ))}
          <DescriptionItem
            label={active ? t('sessionCost.totalSoFar') : t('sessionCost.total')}
            align="end"
            labelClassName="font-medium text-foreground"
            valueClassName="font-medium"
          >
            {formatCents(cost.totalCents, currency)}
          </DescriptionItem>
          {cost.taxLines.length > 0 && cost.netCents != null && (
            <DescriptionItem label={t('sessionCost.net')} align="end">
              {formatCents(cost.netCents, currency)}
            </DescriptionItem>
          )}
          {cost.taxLines.map((line) => (
            <DescriptionItem
              key={line.taxRate}
              label={t('sessionCost.tax', { rate: formatTaxPercent(line.taxRate) })}
              align="end"
            >
              {formatCents(line.taxCents, currency)}
            </DescriptionItem>
          ))}
        </DescriptionList>
        {lines == null && cost.totalCents > 0 && (
          <p className="text-sm text-muted-foreground">
            {cost.limitCapped === true
              ? t('sessionCost.limitCapped', { total: formatCents(cost.totalCents, currency) })
              : t('sessionCost.totalOnly')}
          </p>
        )}
      </div>
    </TabPanel>
  );
}
