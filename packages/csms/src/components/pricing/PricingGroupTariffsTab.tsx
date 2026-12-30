// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { TariffSitesSummary, useChargingTypeLabel } from './TariffScopeFields';
import { TariffCurrentLimitText } from './TariffCurrentLimitField';
import { tariffLoadPriorityInput } from './TariffLoadPriorityField';
import { AlertTriangle } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { CreateButton } from '@/components/create-button';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDecimal, formatTaxPercent } from '@/lib/formatting';
import { DEFAULT_TAX_BASIS } from '@evtivity/lib/price-display';
import { useCompanyTaxBasis } from '@/hooks/use-company-tax-basis';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { Badge } from '@/components/ui/badge';
import {
  formatRestrictionSummary,
  useRestrictionLabels,
  type TariffRestrictions,
} from '@/lib/tariff-restrictions';

interface Tariff {
  id: string;
  pricingGroupId: string;
  name: string;
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  isActive: boolean;
  idleFeePricePerMinute: string | null;
  reservationFeePerMinute: string | null;
  taxRate: string | null;
  restrictions: TariffRestrictions | null;
  priority: number;
  isDefault: boolean;
  chargingType?: 'ac' | 'dc' | 'both';
  siteIds?: string[] | null;
  otherSiteCount?: number;
  maxCurrentA?: number | null;
  loadPriority?: number;
  currentLimitNotEnforcedSiteIds?: string[];
  createdAt: string;
}

interface PricingGroupTariffsTabProps {
  groupId: string;
}

export function PricingGroupTariffsTab({
  groupId,
}: PricingGroupTariffsTabProps): React.JSX.Element {
  const navigate = useNavigate();
  const chargingTypeLabel = useChargingTypeLabel();
  const { t } = useTranslation();
  // Pricing writes are company-wide: the API answers 404 to a site-restricted user.
  const canWrite = useHasCompanyWidePermission('pricing:write');
  // Price labels say whether prices are entered excluding or including tax.
  const taxBasis = useCompanyTaxBasis() ?? DEFAULT_TAX_BASIS;

  const restrictionLabels = useRestrictionLabels();

  const {
    data: tariffs,
    isLoading: tariffsLoading,
    isLoadingError: tariffsError,
    refetch: refetchTariffs,
  } = useQuery({
    queryKey: ['tariffs', groupId],
    queryFn: () => api.get<Tariff[]>(`/v1/pricing-groups/${groupId}/tariffs`),
  });

  return (
    <TabPanel
      title={t('pricing.tariffs')}
      description={t('pricing.defaultTariffHelper')}
      actions={
        canWrite ? (
          <CreateButton
            access={canWrite}
            label={t('pricing.createTariff')}
            onClick={() => {
              void navigate(`/pricing/${groupId}/tariffs/new`);
            }}
          />
        ) : undefined
      }
      isLoading={tariffsLoading}
      isError={tariffsError}
      onRetry={() => {
        void refetchTariffs();
      }}
      isEmpty={tariffs != null && tariffs.length === 0}
      emptyMessage={t('pricing.noTariffsFound')}
    >
      {tariffs != null && tariffs.length > 0 && (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('pricing.tariffName')}</TableHead>
                <TableHead>{t('pricing.tariffType')}</TableHead>
                <TableHead>{t('pricing.chargingType')}</TableHead>
                <TableHead>{t('pricing.siteAvailability')}</TableHead>
                <TableHead>{t('pricing.maxCurrent')}</TableHead>
                <TableHead>{t('pricing.loadPriority')}</TableHead>
                <TableHead>{t('pricing.perKwh', { context: taxBasis })}</TableHead>
                <TableHead>{t('pricing.perMin', { context: taxBasis })}</TableHead>
                <TableHead>{t('pricing.perSession', { context: taxBasis })}</TableHead>
                <TableHead>{t('pricing.idleFeePricePerMinute', { context: taxBasis })}</TableHead>
                <TableHead>{t('pricing.reservationFeePerMinute', { context: taxBasis })}</TableHead>
                <TableHead>{t('pricing.taxRate')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tariffs.map((tariff) => (
                <TableRow
                  key={tariff.id}
                  className="cursor-pointer"
                  data-testid={`tariff-row-${tariff.id}`}
                  onClick={() => {
                    void navigate(`/pricing/${groupId}/tariffs/${tariff.id}`);
                  }}
                >
                  <TableCell className="font-medium text-link" data-testid="row-click-target">
                    {tariff.name}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {tariff.restrictions == null && !tariff.isDefault
                        ? t('pricing.noRestrictionsPlain')
                        : formatRestrictionSummary(tariff.restrictions, restrictionLabels)}
                      {tariff.isDefault && (
                        <Badge variant="secondary">{t('pricing.defaultTariff')}</Badge>
                      )}
                      {!tariff.isActive && <Badge variant="outline">{t('pricing.inactive')}</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>{chargingTypeLabel(tariff.chargingType)}</TableCell>
                  <TableCell className="text-sm">
                    <TariffSitesSummary
                      siteIds={tariff.siteIds}
                      otherSiteCount={tariff.otherSiteCount}
                    />
                  </TableCell>
                  <TableCell className="whitespace-nowrap" data-testid="tariff-max-current">
                    {tariff.chargingType === 'dc' ? (
                      t('common.na')
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        <TariffCurrentLimitText value={tariff.maxCurrentA} />
                        {(tariff.currentLimitNotEnforcedSiteIds?.length ?? 0) > 0 && (
                          <AlertTriangle
                            className="h-4 w-4 text-warning-text"
                            role="img"
                            aria-label={t('pricing.maxCurrentNotEnforcedTitle')}
                          >
                            <title>{t('pricing.maxCurrentNotEnforcedTitle')}</title>
                          </AlertTriangle>
                        )}
                      </span>
                    )}
                  </TableCell>
                  <TableCell data-testid="tariff-load-priority">
                    {tariffLoadPriorityInput(tariff.loadPriority)}
                  </TableCell>
                  <TableCell>{formatDecimal(tariff.pricePerKwh)}</TableCell>
                  <TableCell>{formatDecimal(tariff.pricePerMinute)}</TableCell>
                  <TableCell>{formatDecimal(tariff.pricePerSession)}</TableCell>
                  <TableCell>{formatDecimal(tariff.idleFeePricePerMinute)}</TableCell>
                  <TableCell>{formatDecimal(tariff.reservationFeePerMinute)}</TableCell>
                  <TableCell>
                    {tariff.taxRate == null
                      ? t('pricing.noTax')
                      : t('invoices.taxRateValue', { rate: formatTaxPercent(tariff.taxRate) })}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </TabPanel>
  );
}
