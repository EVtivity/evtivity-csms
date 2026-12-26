// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { getApiErrorCode } from '@/lib/api';

/** The same payment was recorded a few minutes ago (`refuseSimilar`): the user is asked first. */
export function isRecordedAlready(err: unknown): boolean {
  return getApiErrorCode(err) === 'PAYMENT_SIMILAR_RECORDED';
}

/** Asks before the same payment is recorded a second time, for example after a lost answer. */
export function PaymentAgainDialog({
  isPending,
  onCancel,
  onConfirm,
}: {
  isPending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      variant="default"
      title={t('invoices.paymentAgainTitle')}
      description={t('invoices.paymentAgainDescription')}
      confirmLabel={t('invoices.paymentAgain')}
      isPending={isPending}
      onConfirm={() => {
        onConfirm();
        return false;
      }}
    />
  );
}
