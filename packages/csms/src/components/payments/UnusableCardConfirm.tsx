// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ApiError } from '@/lib/api';

interface UnusableCard {
  idToken: string;
  state: 'inactive' | 'revoked' | 'expired';
}

/** The RFID card of a refund refused with PREPAID_CARD_UNUSABLE, else null. */
export function unusableCardOf(error: unknown): UnusableCard | null {
  if (!(error instanceof ApiError)) return null;
  const body = error.body as { code?: unknown; details?: UnusableCard } | null;
  return body?.code === 'PREPAID_CARD_UNUSABLE' ? (body.details ?? null) : null;
}

/** Asks before a prepaid refund goes to an RFID card that is inactive or expired, and names it. */
export function UnusableCardConfirm({
  error,
  isPending,
  onConfirm,
  onCancel,
}: {
  error: unknown;
  isPending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const card = unusableCardOf(error);
  if (card == null) return null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={t('payments.unusableCard.title')}
      description={t('payments.unusableCard.description', {
        card: card.idToken,
        status:
          card.state === 'inactive'
            ? t('common.inactive')
            : t(card.state === 'expired' ? 'tokens.expiredBadge' : 'tokens.revokedBadge'),
      })}
      confirmLabel={t('payments.unusableCard.confirm')}
      isPending={isPending}
      onConfirm={() => {
        onConfirm();
        return false;
      }}
    />
  );
}
