// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { mergeEdits, mergeReload, sameJson } from '@evtivity/lib/merge-edits';
import { useUnsavedChanges } from '@/lib/unsaved-changes';

interface LoadedValuesOptions {
  /**
   * The record the values belong to. Another record under the same mounted
   * form (Prev and Next, another selection, a dialog opened again) starts from
   * its own values: nothing typed for one record reaches the next. Every form
   * of a record passes it (`form-refill-guard.test.ts`).
   */
  recordId?: string;
  /**
   * The values stand and fall together, for a record whose save names the
   * version it was loaded with and is refused with 409 when another user saved
   * meanwhile: a reload never mixes the two versions.
   */
  whole?: boolean;
}

/** The bases that still hold an older value for a field two users changed. */
const olderBases = new WeakSet();

/**
 * True while `base` keeps the older value of a field that the user edited and
 * another user changed: the save compares with it to give its conflict answer.
 */
export function holdsOlderValue(base: object): boolean {
  return olderBases.has(base);
}

/**
 * Form values of a stored record or of the settings. A reload (a refetch
 * interval, another card's save, a toggle, window focus) changes the fields
 * the user has not touched, so a save of the whole record never puts back what
 * another user changed meanwhile, and keeps every edited field as typed.
 * `onReplace` runs when a reload changed the values and no edit is left, and
 * when the form starts with another record, so it can reset its submitted state.
 *
 * The third item, `takeNextLoad(saved)`, is for the form's own save: call it
 * with the values the save sent, and the next reload replaces each field that
 * still holds its sent value, also when the server stored it in another form
 * (a trimmed URL, a normalized number). Edits made after the save stay.
 *
 * The fourth item, `base`, is the loaded value of each field since the form
 * last took it. A field that equals `base` was not edited, so a save leaves
 * out an untouched secret (`isEditedField`) and never puts back one
 * that another user rotated. For a field two users changed it stays the older
 * value (`holdsOlderValue`).
 *
 * The form reports its edits (`useUnsavedChanges`), so leaving the page asks first.
 */
export function useLoadedValues<T extends object>(
  loaded: T,
  onReplace?: () => void,
  { recordId = '', whole = false }: LoadedValuesOptions = {},
): [T, Dispatch<SetStateAction<T>>, (saved: T) => void, T] {
  const [values, setValues] = useState<T>(loaded);
  const [base, setBase] = useState<T>(loaded);
  const loadedKey = JSON.stringify(loaded);
  const [previousKey, setPreviousKey] = useState(loadedKey);
  const [previousRecord, setPreviousRecord] = useState(recordId);
  const [saved, setSaved] = useState<T | null>(null);
  if (previousRecord !== recordId) {
    setPreviousRecord(recordId);
    setPreviousKey(loadedKey);
    setSaved(null);
    setValues(loaded);
    setBase(loaded);
    onReplace?.();
  } else if (previousKey !== loadedKey) {
    setPreviousKey(loadedKey);
    setSaved(null);
    if (sameJson(values, loaded)) {
      setBase(loaded);
    } else if (sameJson(values, base) || sameJson(values, saved)) {
      setValues(loaded);
      setBase(loaded);
      onReplace?.();
    } else if (!whole) {
      const merged = mergeReload(values, base, loaded, saved ?? undefined);
      if (!sameJson(merged.value, values)) setValues(merged.value as T);
      if (!sameJson(merged.base, base)) {
        if (merged.conflict) olderBases.add(merged.base as T);
        setBase(merged.base as T);
      }
    }
  }
  const valuesKey = JSON.stringify(values);
  useUnsavedChanges(
    valuesKey !== loadedKey && (saved == null || valuesKey !== JSON.stringify(saved)),
  );
  const takeNextLoad = useCallback((sent: T) => {
    setSaved(sent);
  }, []);
  return [values, setValues, takeNextLoad, base];
}

/** Setters of single fields: `const setName = fieldSetter(setForm)('name')`. */
export function fieldSetter<T extends object>(
  setValues: Dispatch<SetStateAction<T>>,
): <K extends keyof T>(key: K) => (value: T[K]) => void {
  return (key) => (value) => {
    setValues((current) => ({ ...current, [key]: value }));
  };
}

/**
 * The fields of a save body the user edited: those that differ from the body of
 * the loaded values (`base`). A save of a stored record sends these only, so a
 * field nobody touched never puts back what another user changed meanwhile,
 * also when the page has not read the record again. Fields the API takes only
 * together stay one value of the body, or are added by the form.
 */
export function changedFields<T extends object>(body: T, loadedBody: T): Partial<T> {
  const loaded = new Map<string, unknown>(Object.entries(loadedBody));
  return Object.fromEntries(
    Object.entries(body).filter(([key, value]) => !sameJson(value, loaded.get(key))),
  ) as Partial<T>;
}

/**
 * The typed values on top of the record as it is stored now, for a route that
 * takes the whole record only: read it, merge, save. An untouched field takes
 * the stored value, an edited one the typed value.
 */
export function mergeOntoStored<T extends object>(values: T, base: T, stored: T): T {
  return mergeEdits(values, base, stored);
}

/** The field holds another value than the form loaded: the user edited it. */
export function isEditedField<T extends object>(values: T, base: T, key: keyof T): boolean {
  return values[key] !== base[key];
}

/**
 * The values to compare edits with for the Unsaved changes note: the last
 * saved values until the next load replaces them.
 */
export function useSavedBaseline<T>(loaded: T): [T, (saved: T) => void] {
  const [saved, setSaved] = useState<{ loadedKey: string; value: T } | null>(null);
  const loadedKey = JSON.stringify(loaded);
  // Forgotten with the first other load: another user can put the value from before the save back.
  if (saved != null && saved.loadedKey !== loadedKey) setSaved(null);
  const baseline = saved != null && saved.loadedKey === loadedKey ? saved.value : loaded;
  return [
    baseline,
    (value: T) => {
      setSaved({ loadedKey, value });
    },
  ];
}
