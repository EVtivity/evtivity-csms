// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/** The marker values the API and the database write for a hidden secret. */
const REDACTED_VALUES = new Set(['<redacted>', '[redacted]']);

export interface AuditFieldChange {
  /** Field key, nested keys one level deep joined with a dot (`address.city`). */
  key: string;
  before: unknown;
  after: unknown;
  /** Whether the value differs between before and after. */
  changed: boolean;
  /** The side that holds no value for the field at all (an erased field holds null). */
  notRecorded?: 'before' | 'after';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The snapshot as fields. A non-object snapshot (a bare value) is one field
 * named `value`; nested objects are flattened one level with dotted keys.
 */
function flatten(snapshot: unknown): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  if (snapshot == null) return fields;
  if (!isPlainObject(snapshot)) {
    fields.set('value', snapshot);
    return fields;
  }
  for (const [key, value] of Object.entries(snapshot)) {
    if (isPlainObject(value) && Object.keys(value).length > 0) {
      for (const [inner, innerValue] of Object.entries(value)) {
        fields.set(`${key}.${inner}`, innerValue);
      }
    } else {
      fields.set(key, value);
    }
  }
  return fields;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether the snapshot holds the field, also as an emptied parent (`address: null`). */
function records(snapshot: unknown, fields: Map<string, unknown>, key: string): boolean {
  if (fields.has(key)) return true;
  const [parent = key] = key.split('.');
  return isPlainObject(snapshot) && parent in snapshot;
}

/**
 * Every field of an audit row's before and after snapshots, in the order they
 * first appear (before first), with whether each changed.
 *
 * With both snapshots, a field that only one holds is `notRecorded` on the
 * other. Only in before: nothing says it changed (station edits up to v0.1.56
 * stored a full row before and a partial one after). Only in after: a fact of
 * the event, such as the reply of a station. `updatedAt` moves with every
 * edit and never counts as a change.
 */
export function auditFieldChanges(before: unknown, after: unknown): AuditFieldChange[] {
  const b = flatten(before);
  const a = flatten(after);
  const keys = [...b.keys(), ...[...a.keys()].filter((k) => !b.has(k))];
  return keys.map((key) => {
    const bv = b.get(key);
    const av = a.get(key);
    if (before != null && after != null) {
      if (!records(after, a, key)) {
        return { key, before: bv, after: av, changed: false, notRecorded: 'after' as const };
      }
      if (!records(before, b, key)) {
        return { key, before: bv, after: av, changed: true, notRecorded: 'before' as const };
      }
      if (key === 'updatedAt') return { key, before: bv, after: av, changed: false };
    }
    return { key, before: bv, after: av, changed: !sameValue(bv, av) };
  });
}

export function isRedactedValue(value: unknown): boolean {
  return typeof value === 'string' && REDACTED_VALUES.has(value);
}

/** A stored field key as words: `carbonRegionCode` -> `Carbon region code`. */
export function humanizeFieldKey(key: string): string {
  const words = key
    .split('.')
    .map((part) =>
      part
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .trim(),
    )
    .filter((part) => part !== '')
    .join(' ')
    .toLowerCase();
  if (words === '') return key;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Whether a field holds an amount of money in cents (`prepaidBalanceCents`, `limit_cents`). */
export function isCentsField(key: string): boolean {
  return /(?:Cents|_cents)$/.test(key);
}

/** The field's label: an `audit.fields.<key>` translation, else the humanized key. */
export function auditFieldLabel(t: TFunction, key: string): string {
  return t(`audit.fields.${key}`, {
    defaultValue: humanizeFieldKey(isCentsField(key) ? key.replace(/_?cents$/i, '') : key),
  });
}
