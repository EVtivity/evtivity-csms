// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/components/ui/toast';
import { isStaleSimError, simErrorMessage } from '@/components/sim/sim-connectivity';

/**
 * The `onError` of every change on the SIM page: the notice says why it was refused. A refusal
 * because another person changed the SIM meanwhile also closes the window, whose question no longer
 * fits, and loads the SIM again, so the page shows the state of now.
 */
export function useSimChangeError(
  message: (err: unknown, t: TFunction) => string = simErrorMessage,
): (err: unknown, close: () => void) => void {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  return useCallback(
    (err, close) => {
      toast({ variant: 'destructive', title: message(err, t) });
      if (!isStaleSimError(err)) return;
      close();
      // The SIM, its attachments, the list and the Connectivity tab of its station.
      void queryClient.invalidateQueries({ queryKey: ['sims'] });
      void queryClient.invalidateQueries({ queryKey: ['station-sim'] });
    },
    [message, queryClient, t, toast],
  );
}
