// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { notifyManager, useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

interface SettingSwitchOptions {
  /** The stored value, with the default of a setting that has no row. */
  stored: boolean;
  /** The setting key (`PUT /v1/settings/:key`), or the save of a switch with a route of its own. */
  save: string | ((value: boolean) => Promise<unknown>);
  /** Queries to read again after a save, beside `['settings']` (which holds the feature flags too). */
  refresh?: readonly QueryKey[];
}

/** A change on its way: the new value and the stored one it replaces. */
interface SentValue {
  value: boolean;
  before: boolean;
}

export interface SettingSwitch {
  /** What the switch shows: the new value while its save runs, else the stored one. */
  checked: boolean;
  /** Saves the value at once. */
  change: (value: boolean) => void;
  isPending: boolean;
}

/**
 * A settings switch that saves at once. It shows the new value while the save
 * runs and until the settings are read again; from then on it shows what is
 * stored, also when another person set it back meanwhile. A failed save puts
 * the stored value back, says why in a toast and reads the settings again: the
 * save may have arrived although its reply was lost.
 */
export function useSettingSwitch({
  stored,
  save,
  refresh = [],
}: SettingSwitchOptions): SettingSwitch {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [sent, setSent] = useState<SentValue | null>(null);
  // Another stored value arrived: it counts from here on.
  if (sent != null && sent.before !== stored) setSent(null);

  const mutation = useMutation({
    mutationFn: ({ value }: SentValue) =>
      typeof save === 'string' ? api.put(`/v1/settings/${save}`, { value }) : save(value),
    onError: (err: unknown) => {
      setSent(null);
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
    onSettled: (_data, _err, change) => {
      Promise.all(
        [['settings'], ...refresh].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }, { throwOnError: true }),
        ),
      ).then(
        () => {
          // After the notification of the loaded settings, so the old value never shows between.
          notifyManager.schedule(() => {
            // A change made since then has its own save.
            setSent((current) => (current === change ? null : current));
          });
        },
        () => {
          // Not read again: the saved value is newer than the one that was loaded.
        },
      );
    },
  });

  return {
    checked: sent != null && sent.before === stored ? sent.value : stored,
    change: (value) => {
      const change = { value, before: stored };
      setSent(change);
      mutation.mutate(change);
    },
    isPending: mutation.isPending,
  };
}
