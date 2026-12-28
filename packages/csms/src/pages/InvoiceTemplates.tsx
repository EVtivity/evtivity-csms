// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertCircle } from 'lucide-react';
import { DetailPage } from '@/components/ui/detail-page';
import { CreateButton } from '@/components/create-button';
import { TemplateBadges } from '@/components/invoice-template/TemplateBadges';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { useTab } from '@/hooks/use-tab';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { INVOICE_TEMPLATES_KEY } from '@/lib/invoice-templates';
import type { InvoiceTemplateSummary } from '@/lib/invoice-templates';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { CheckboxField } from '@/components/ui/checkbox-field';

/** Settings > Invoice Templates: every template, archived ones on request. */
export function InvoiceTemplates(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const canWrite = useHasPermission('settings.invoiceTemplates:write');
  const [archived, setArchived] = useTab('', 'archived');
  const includeArchived = archived === '1';

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...INVOICE_TEMPLATES_KEY, { includeArchived }],
    queryFn: () =>
      api.get<InvoiceTemplateSummary[]>(
        `/v1/invoice-templates${includeArchived ? '?includeArchived=true' : ''}`,
      ),
  });
  const templates = data ?? [];
  const missingNote = templates.filter((tpl) => tpl.exemptionNoteMissing === true);

  return (
    <DetailPage
      backTo="/settings?tab=payment&sub=invoices"
      title={t('invoiceTemplates.title')}
      actions={
        canWrite ? (
          <CreateButton
            label={t('invoiceTemplates.newTemplate')}
            access="settings.invoiceTemplates:write"
            onClick={() => {
              void navigate('/settings/invoice-templates/new');
            }}
          />
        ) : null
      }
    >
      <p className="text-sm text-muted-foreground">{t('invoiceTemplates.description')}</p>
      {missingNote.length > 0 && (
        <Alert variant="destructive" className="items-start" data-testid="exemption-note-missing">
          <AlertCircle className="mt-0.5" />
          <div className="min-w-0 space-y-1">
            <AlertTitle>{t('invoiceTemplates.exemptionNoteMissing.title')}</AlertTitle>
            <AlertDescription>
              {t('invoiceTemplates.exemptionNoteMissing.body', {
                templates: missingNote.map((tpl) => tpl.name).join(', '),
              })}
            </AlertDescription>
          </div>
        </Alert>
      )}
      <Card>
        <CardContent className="space-y-4 pt-6">
          <div className="space-y-1">
            <CheckboxField
              id="invoice-templates-archived"
              label={t('invoiceTemplates.showArchived')}
              help={t('invoiceTemplates.showArchivedHelp')}
              helpId="invoice-templates-archived-help"
              checked={includeArchived}
              onChange={(e) => {
                setArchived(e.target.checked ? '1' : '');
              }}
            />
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('invoiceTemplates.name')}</TableHead>
                  <TableHead>{t('invoiceTemplates.style')}</TableHead>
                  <TableHead>{t('invoiceTemplates.revision')}</TableHead>
                  <TableHead>{t('invoiceTemplates.statusColumn')}</TableHead>
                  <TableHead>{t('invoiceTemplates.updatedAt')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableStateRow colSpan={5}>
                    <LoadingState />
                  </TableStateRow>
                ) : isError ? (
                  <TableStateRow colSpan={5}>
                    <ErrorState
                      onRetry={() => {
                        void refetch();
                      }}
                    />
                  </TableStateRow>
                ) : templates.length === 0 ? (
                  <TableStateRow colSpan={5}>
                    <EmptyState>{t('invoiceTemplates.noTemplates')}</EmptyState>
                  </TableStateRow>
                ) : (
                  templates.map((tpl) => (
                    <TableRow
                      key={tpl.id}
                      className="cursor-pointer"
                      data-testid={`invoice-template-row-${tpl.id}`}
                      onClick={() => {
                        void navigate(`/settings/invoice-templates/${tpl.id}`);
                      }}
                    >
                      <TableCell className="font-medium text-link" data-testid="row-click-target">
                        {tpl.name}
                      </TableCell>
                      <TableCell>
                        {tpl.style != null
                          ? t(`invoiceTemplates.styles.${tpl.style}`)
                          : t('common.na')}
                      </TableCell>
                      <TableCell>{tpl.revision ?? t('common.na')}</TableCell>
                      <TableCell>
                        <span className="inline-flex flex-wrap items-center gap-2">
                          {templateLive(tpl) && (
                            <span className="text-sm">{t('invoiceTemplates.live')}</span>
                          )}
                          <TemplateBadges template={tpl} />
                        </span>
                      </TableCell>
                      <TableCell>{formatDateTime(tpl.updatedAt, timezone)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </DetailPage>
  );
}

function templateLive(tpl: InvoiceTemplateSummary): boolean {
  return tpl.archivedAt == null;
}
