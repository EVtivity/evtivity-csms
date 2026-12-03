// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { INVOICE_TEMPLATES_KEY } from '@/lib/invoice-templates';
import type { InvoiceTemplateSummary } from '@/lib/invoice-templates';

/**
 * The live templates a fleet or driver can be given, and whether the user may
 * read them (`settings.invoiceTemplates:read`, which the assignment needs).
 */
export function useTemplateOptions(): {
  canAssign: boolean;
  templates: InvoiceTemplateSummary[];
  isLoading: boolean;
} {
  const canAssign = useHasPermission('settings.invoiceTemplates:read');
  const query = useQuery({
    queryKey: [...INVOICE_TEMPLATES_KEY, { includeArchived: false }],
    queryFn: () => api.get<InvoiceTemplateSummary[]>('/v1/invoice-templates'),
    enabled: canAssign,
  });
  return { canAssign, templates: query.data ?? [], isLoading: query.isLoading };
}

/** The name of an assigned template, or null for the default one or one not listed. */
export function templateName(
  templates: readonly InvoiceTemplateSummary[],
  id: string | null | undefined,
): string | null {
  if (id == null) return null;
  return templates.find((tpl) => tpl.id === id)?.name ?? null;
}
