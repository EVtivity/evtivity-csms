// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import {
  PAYMENT_STATE_VARIANT,
  paymentStateLabel,
  type InvoicePaymentState,
} from '@/components/invoices/payment-labels';

interface PaymentStateBadgeProps {
  /** Null for a draft, void or credited invoice and a credit note: nothing is owed. */
  state: InvoicePaymentState | null;
}

/** The payment state of an invoice as a badge with its name; n/a when nothing is owed. */
export function PaymentStateBadge({ state }: PaymentStateBadgeProps): React.JSX.Element {
  const { t } = useTranslation();
  if (state == null) return <span className="text-muted-foreground">{t('common.na')}</span>;
  return (
    <Badge variant={PAYMENT_STATE_VARIANT[state]} data-testid="payment-state-badge">
      {paymentStateLabel(t, state)}
    </Badge>
  );
}
