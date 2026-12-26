// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

/** Asks before a schedule with a limit of 0 is saved: it stops charging. */
export function StopChargingConfirm({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('smartCharging.stopChargingTitle')}
      description={t('smartCharging.stopChargingDescription')}
      confirmLabel={t('smartCharging.stopChargingConfirm')}
      onConfirm={onConfirm}
    />
  );
}
