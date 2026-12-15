// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AI_STATUS_KEY } from '@/components/ai/use-ai-status';
import { api } from '@/lib/api';
import { settingSecret } from './stored-secret';

export type Values = Record<string, string>;

/**
 * A stored API key of this provider: the settings GET returns only
 * `ai.<provider>.apiKeyConfigured`, never the key (security case 759).
 */
export function providerKeyConfigured(
  settings: Record<string, unknown> | undefined,
  provider: string,
): boolean {
  return settingSecret(settings, `ai.${provider}.apiKeyEnc`).configured;
}

/**
 * Writes only the keys whose value changed, through the generic settings PUT.
 * `extraWrites` adds writes the comparison cannot find, such as a stored
 * secret the user replaces or removes (`secretChange`); they go after the
 * compared keys, so a key typed with a new base URL is saved after the base
 * URL clears the stored one (case 760). `extraBody` adds fields to the body of
 * a compared key, such as the fresh proof of a base URL change.
 */
export function useSaveKeys(
  keys: readonly string[],
  loaded: Values,
  toValue: (key: string, v: string) => unknown,
  extraWrites?: (values: Values) => ReadonlyArray<readonly [string, unknown]>,
  extraBody?: (key: string) => Record<string, unknown> | undefined,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (values: Values) => {
      const changed = keys.filter(
        (k) => toValue(k, values[k] ?? '') !== toValue(k, loaded[k] ?? ''),
      );
      for (const key of changed) {
        await api.put(`/v1/settings/${key}`, {
          value: toValue(key, values[key] ?? ''),
          ...extraBody?.(key),
        });
      }
      for (const [key, value] of extraWrites?.(values) ?? []) {
        await api.put(`/v1/settings/${key}`, { value });
      }
    },
    // Settled: keys written before a failed one are saved, so reload either way.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['security-public'] });
      void queryClient.invalidateQueries({ queryKey: AI_STATUS_KEY });
    },
  });
}
