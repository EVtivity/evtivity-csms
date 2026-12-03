// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { api } from '@/lib/api';
import { INVOICE_TEMPLATES_KEY } from '@/lib/invoice-templates';
import type { InvoiceTemplateDetail, InvoiceTemplateSummary } from '@/lib/invoice-templates';
import { uiInvoiceLanguage } from './LabelsFields';
import { LivePdfPreview } from './LivePdfPreview';

interface Props {
  /** The unsaved settings of the card (key to value), laid over the stored ones. */
  sourcesOverride: Record<string, unknown>;
}

/** The default template on a sample driver invoice, with the card's unsaved values. */
export function DefaultTemplatePreview({ sourcesOverride }: Props): React.JSX.Element {
  const { i18n } = useTranslation();
  const template = useQuery({
    queryKey: [...INVOICE_TEMPLATES_KEY, 'default'],
    queryFn: async () => {
      const list = await api.get<InvoiceTemplateSummary[]>('/v1/invoice-templates');
      const fallback = list.find((tpl) => tpl.isDefault) ?? list[0];
      if (fallback == null) throw new Error('No invoice template');
      return api.get<InvoiceTemplateDetail>(`/v1/invoice-templates/${fallback.id}`);
    },
  });
  if (template.isLoading) return <LoadingState />;
  if (template.data == null) {
    return (
      <ErrorState
        onRetry={() => {
          void template.refetch();
        }}
      />
    );
  }
  return (
    <LivePdfPreview
      request={{
        document: template.data.currentRevision.document,
        letterheadSha256: template.data.currentRevision.letterheadSha256,
        language: uiInvoiceLanguage(i18n.language),
        sample: 'driver',
        sourcesOverride,
      }}
    />
  );
}
