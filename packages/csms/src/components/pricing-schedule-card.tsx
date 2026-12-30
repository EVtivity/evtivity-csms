// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { tariffCostFormula, type TariffScheduleItem } from '@/lib/tariff-schedule';
import { api } from '@/lib/api';
import { scheduleCurrentLabel } from '@/lib/schedule-current';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { formatRestrictionSummary, useRestrictionLabels } from '@/lib/tariff-restrictions';

export interface PricingScheduleCardProps {
  groupId: string;
  /**
   * Timezone the current tariff is marked in, e.g. the site's. Without it the
   * API uses the system timezone setting.
   */
  timezone?: string | undefined;
}

function scheduleUrl(groupId: string, timezone?: string): string {
  const base = `/v1/pricing-groups/${groupId}/schedule`;
  return timezone != null ? `${base}?timezone=${encodeURIComponent(timezone)}` : base;
}

export function PricingScheduleCard({
  groupId,
  timezone,
}: PricingScheduleCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { currency } = useCompanyCurrency();
  const restrictionLabels = useRestrictionLabels();

  const { data: schedule } = useQuery({
    queryKey: ['pricing-schedule', groupId, timezone ?? null],
    queryFn: () => api.get<TariffScheduleItem[]>(scheduleUrl(groupId, timezone)),
    refetchInterval: 60_000,
  });

  if (schedule == null || schedule.length === 0) {
    return <></>;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('pricing.schedule')}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('pricing.tariffName')}</TableHead>
                <TableHead>{t('pricing.tariffType')}</TableHead>
                <TableHead>{t('pricing.priority')}</TableHead>
                <TableHead>{t('pricing.costFormula')}</TableHead>
                <TableHead>{t('pricing.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedule.map((item) => (
                <TableRow key={item.id} className={item.isCurrent ? 'bg-primary/5' : ''}>
                  <TableCell className="font-medium">{item.name}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatRestrictionSummary(item.restrictions, restrictionLabels)}
                  </TableCell>
                  <TableCell>{item.priority}</TableCell>
                  <TableCell className="text-sm">{tariffCostFormula(item, t, currency)}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1.5">
                      {item.isDefault && (
                        <Badge variant="secondary">{t('pricing.defaultTariff')}</Badge>
                      )}
                      {item.isCurrent && (
                        <Badge variant="success">{scheduleCurrentLabel(item, t)}</Badge>
                      )}
                      {item.currentAtSomeSites === true && (
                        <Badge variant="outline">{scheduleCurrentLabel(item, t)}</Badge>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
