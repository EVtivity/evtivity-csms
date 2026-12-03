// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { templateBadges } from '@/lib/invoice-templates';
import type { InvoiceTemplateSummary } from '@/lib/invoice-templates';

const VARIANT = { default: 'info', system: 'secondary', archived: 'outline' } as const;

/** Default, System and Archived badges of a template. */
export function TemplateBadges({
  template,
}: {
  template: Pick<InvoiceTemplateSummary, 'isDefault' | 'isSystem' | 'archivedAt'>;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap gap-1">
      {templateBadges(template).map((b) => (
        <Badge key={b} variant={VARIANT[b]}>
          {t(`invoiceTemplates.${b}`)}
        </Badge>
      ))}
    </span>
  );
}
