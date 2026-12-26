// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { InfoNote } from '@/components/ui/info-note';
import { formatCents } from '@/lib/formatting';

/** Says that the invoice was not issued because its total moved, and names the new one. */
export function InvoiceTotalChanged({
  question,
}: {
  question: { totalCents: number; currency: string };
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <InfoNote tone="warning">
      {t('invoices.totalChanged', { total: formatCents(question.totalCents, question.currency) })}
    </InfoNote>
  );
}
