// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AI_STATUS_KEY } from '@/components/ai/use-ai-status';
import { useSettingsSave, type SettingEntries } from '@/hooks/use-settings-save';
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
 * Writes only the keys whose value changed (`useSettingsSave`; `base`: the
 * values the form loaded).
 * `extraWrites` adds writes the comparison cannot find, such as a stored
 * secret the user replaces or removes (`secretChange`); they go after the
 * compared keys, so a key typed with a new base URL is saved after the base
 * URL clears the stored one (case 760). `extraBody` adds fields to the body of
 * a compared key, such as the fresh proof of a base URL change.
 */
export function useSaveKeys(
  keys: readonly string[],
  base: Values,
  toValue: (key: string, v: string) => unknown,
  extraWrites?: (values: Values) => ReadonlyArray<readonly [string, unknown]>,
  extraBody?: (key: string) => Record<string, unknown> | undefined,
) {
  const queryClient = useQueryClient();
  const saveSettings = useSettingsSave(base);
  return useMutation({
    mutationFn: async (values: Values) => {
      const entriesOf = (form: Values): SettingEntries =>
        Object.fromEntries(keys.map((key) => [key, toValue(key, form[key] ?? '')]));
      const bodies = keys.map((key): [string, Record<string, unknown> | undefined] => [
        key,
        extraBody?.(key),
      ]);
      await saveSettings(
        entriesOf(values),
        entriesOf(base),
        Object.fromEntries(
          bodies.filter((body): body is [string, Record<string, unknown>] => body[1] != null),
        ),
      );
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
