// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { CardFooter, CardList, CardListItem, CardListLink } from '@/components/ui/card';
import { EntityLink } from '@/components/entity-link';
import { useCanOpenPath } from '@/navigation/route-access';
import { ChartBody, type QueryState } from '@/components/charts/ChartBody';
import { formatCents } from '@/lib/formatting';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { formatDate } from '@/lib/timezone';
import type { FleetSummaryInvoice } from '@/hooks/use-fleet-dashboard';
import { ChartCard } from '@/components/charts/ChartCard';

interface FleetInvoicesWidgetProps {
  invoices: FleetSummaryInvoice[];
  actions?: React.ReactNode;
  state?: QueryState;
  /** The page with every invoice of the fleet shown (its Billing tab); no link without one. */
  viewAllTo?: string | undefined;
}

/** The latest fleet invoices and credit notes of the fleets the Dashboard shows. */
export function FleetInvoicesWidget({
  invoices,
  actions,
  state,
  viewAllTo,
}: FleetInvoicesWidgetProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useCompanyTimezone();
  const canOpen = useCanOpenPath();
  return (
    <ChartCard
      footer={
        viewAllTo != null && (
          <CardFooter variant="divided">
            <EntityLink
              fallback={null}
              to={viewAllTo}
              className={buttonVariants({ variant: 'link', size: 'xs' })}
              data-testid="fleet-invoices-view-all"
            >
              {t('dashboard.fleet.viewAllInvoices')}
            </EntityLink>
          </CardFooter>
        )
      }
      title={t('dashboard.fleet.invoicesChart')}
      info={t('dashboard.fleet.invoicesInfo')}
      actions={actions}
      contentVariant={invoices.length > 0 ? 'list' : 'default'}
    >
      <ChartBody
        state={state}
        isEmpty={invoices.length === 0}
        emptyText={t('dashboard.fleet.noInvoices')}
      >
        <CardList>
          {invoices.map((invoice) => {
            const to = `/invoices/${invoice.id}`;
            const row = (
              <>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{invoice.invoiceNumber}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {invoice.fleetName}
                    {invoice.issuedAt != null && ` · ${formatDate(invoice.issuedAt, timezone)}`}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="text-sm tabular-nums">
                    {formatCents(invoice.totalCents, invoice.currency)}
                  </span>
                  <Badge variant={invoice.kind === 'credit_note' ? 'info' : 'secondary'}>
                    {invoice.kind === 'credit_note'
                      ? t('dashboard.fleet.creditNote')
                      : t(`invoices.status.${invoice.status}`, invoice.status)}
                  </Badge>
                </div>
              </>
            );
            // A row opens the invoice only for a viewer the invoice page admits.
            return canOpen(to) ? (
              <CardListLink key={invoice.id} to={to}>
                {row}
              </CardListLink>
            ) : (
              <CardListItem key={invoice.id}>{row}</CardListItem>
            );
          })}
        </CardList>
      </ChartBody>
    </ChartCard>
  );
}
