// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { FileText } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';

/** Settings > Payment: the way to the invoice templates, with their read permission. */
export function InvoiceTemplatesCard(): React.JSX.Element | null {
  const { t } = useTranslation();
  const canRead = useHasPermission('settings.invoiceTemplates:read');
  const allSites = useHasAllSiteAccess();
  if (!canRead || !allSites) return null;
  return (
    <Card data-testid="invoice-templates-card">
      <CardHeader>
        <CardTitle>{t('invoiceTemplates.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t('invoiceTemplates.settingsCard.description')}
        </p>
        <Link to="/settings/invoice-templates" className={buttonVariants({ variant: 'outline' })}>
          <FileText className="h-4 w-4" />
          {t('invoiceTemplates.settingsCard.open')}
        </Link>
      </CardContent>
    </Card>
  );
}
