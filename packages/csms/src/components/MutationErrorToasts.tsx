// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/components/ui/toast';
import { getErrorMessage } from '@/lib/error-message';

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: {
      /**
       * Shows the refusal of the server as a toast. For an action without a
       * place of its own for an error (a delete behind a closed dialog, a
       * switch, a refresh); a form shows `SaveError` instead.
       */
      errorToast?: boolean;
    };
  }
}

/** Shows the failed actions marked `meta: { errorToast: true }`. Mounted once, inside the toasts. */
export function MutationErrorToasts(): null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'error') return;
        if (event.mutation.meta?.errorToast !== true) return;
        toast({ title: getErrorMessage(event.action.error, t), variant: 'destructive' });
      }),
    [queryClient, toast, t],
  );
  return null;
}
