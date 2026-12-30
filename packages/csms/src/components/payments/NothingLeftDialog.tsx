// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

interface NothingLeftDialogProps {
  title: string;
  /** After a lost answer the money may have gone with this person's own try. */
  maybeSaved: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Takes the place of an open dialog once its payment has no money left to assign or refund. */
export function NothingLeftDialog({
  title,
  maybeSaved,
  onOpenChange,
}: NothingLeftDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      variant="default"
      closeOnly
      title={title}
      description={t(maybeSaved ? 'finance.payments.maybeSaved' : 'finance.payments.nothingLeft')}
      confirmLabel={title}
      onConfirm={() => false}
    />
  );
}
