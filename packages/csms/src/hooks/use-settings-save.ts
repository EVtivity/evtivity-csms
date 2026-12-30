// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { sameJson } from '@evtivity/lib/merge-edits';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { holdsOlderValue } from '@/hooks/use-loaded-values';
import { readBeforeSave } from '@/lib/read-before-save';
import { settingLabel } from '@/lib/setting-labels';

type Settings = Record<string, unknown>;
/** Setting keys with the value a save stores, in the order they are written. */
export type SettingEntries = Record<string, unknown>;

/** Settings that make one value: when one of them changed, one request writes them all. */
export interface SettingsTogether {
  keys: readonly string[];
  save: (next: SettingEntries) => Promise<unknown>;
}

/**
 * The save of a settings form that writes its keys through `/v1/settings/:key`.
 *
 * Only the values the user changed are written, so two people on one page
 * never put back each other's fields. When another person changed one of the
 * same fields meanwhile, nothing is written and the save says so; saving again
 * replaces their value. Their changes of other fields stay, with a note.
 *
 * The returned function takes the settings of the form values, those of `base`,
 * and more fields for the body of one key (a proof).
 *
 * @param base the values the form loaded (the fourth item of `useLoadedValues`)
 * @param together settings a route of their own writes in one request
 */
export function useSettingsSave(
  base: object,
  together?: SettingsTogether,
): (
  next: SettingEntries,
  before: SettingEntries,
  extraBody?: Record<string, object>,
) => Promise<void> {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const cached = queryClient.getQueryData<Settings>(['settings']);
  // The stored settings the form was filled from: they change with `base`, and with the first
  // load when the form was mounted before it (a page opened by its address), also when the
  // loaded values equal the defaults the form showed. While `base` keeps the older value of a
  // field two people changed, the older settings stay: they show that conflict.
  const [seen, setSeen] = useState({ base, stored: cached });
  if (seen.base !== base || (seen.stored == null && cached != null)) {
    setSeen({ base, stored: holdsOlderValue(base) && seen.stored != null ? seen.stored : cached });
  }
  // The values of others the user was told about; the next save replaces them.
  const told = useRef(new Map<string, unknown>());
  // What this form saved itself since it was filled.
  const own = useRef(new Map<string, unknown>());

  return async (next, before, extraBody = {}) => {
    const edited = Object.keys(next).filter((key) => !sameJson(next[key], before[key]));
    const joined = together?.keys.some((key) => edited.includes(key)) === true ? together : null;
    // A value that is written along counts as changed: another person's may be there meanwhile.
    const changed = Object.keys(next).filter(
      (key) => edited.includes(key) || joined?.keys.includes(key) === true,
    );
    if (changed.length === 0) return;

    const stored = await readBeforeSave<Settings | undefined>('/v1/settings');
    const theirs =
      stored == null || seen.stored == null
        ? []
        : Object.keys(next).filter(
            (key) =>
              !sameJson(stored[key], seen.stored?.[key]) &&
              !sameJson(stored[key], next[key]) &&
              !(own.current.has(key) && sameJson(stored[key], own.current.get(key))),
          );
    const names = (keys: string[]): string => keys.map((key) => settingLabel(key, t)).join(', ');
    const conflicts = theirs.filter(
      (key) =>
        changed.includes(key) &&
        !(told.current.has(key) && sameJson(told.current.get(key), stored?.[key])),
    );
    if (conflicts.length > 0) {
      for (const key of conflicts) told.current.set(key, stored?.[key]);
      throw new Error(t('settings.changedByOther', { fields: names(conflicts) }));
    }
    if (joined != null) {
      await joined.save(next);
      for (const key of joined.keys) own.current.set(key, next[key]);
    }
    for (const key of changed) {
      if (joined?.keys.includes(key) === true) continue;
      const saved = await api.put<{ value?: unknown } | undefined>(`/v1/settings/${key}`, {
        value: next[key],
        ...extraBody[key],
      });
      // One's own save is not the change of another person, also as the API stored it.
      own.current.set(key, saved?.value ?? next[key]);
    }
    told.current.clear();
    const kept = theirs.filter((key) => !changed.includes(key));
    if (kept.length > 0) toast({ title: t('settings.otherFieldsKept', { fields: names(kept) }) });
  };
}
