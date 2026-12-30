// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui/toast';

/**
 * The toast of a push or clear the API answered with an empty `pushId`: no station the
 * template targets is online, so nothing was sent.
 */
export function usePushNotSentToast(): () => void {
  const { t } = useTranslation();
  const { toast } = useToast();
  return () => {
    toast({
      variant: 'warning',
      title: t('smartCharging.nothingSent'),
      description: t('smartCharging.nothingSentDescription'),
    });
  };
}
