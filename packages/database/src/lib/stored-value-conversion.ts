// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { tryParseJson, typedSettingValue } from '@evtivity/lib';

export interface StoredValueConversion {
  /** Settings and role permissions stored in their own type now. */
  converted: number;
  /** What stays as it is, because it cannot be read or written, by name and never by value. */
  skipped: string[];
}

/** One row on its own: a value the database refuses skips that row, never the others. */
async function convertRow(
  name: string,
  result: StoredValueConversion,
  write: () => Promise<unknown>,
): Promise<void> {
  try {
    await write();
    result.converted += 1;
  } catch {
    // fail-open: the row stays as it is and is counted, an update never stops on it.
    result.skipped.push(name);
  }
}

/**
 * Stores the settings and role permissions that hold a value as the wrong type
 * in their own type (`typedSettingValue`): "true" of a switch as true, 94105 of
 * a ZIP code as text, permissions the first releases stored as JSON inside a
 * text as a list. A row that changed meanwhile keeps its new value. Both tables
 * are small; the event and log tables are never rewritten (`packedJsonb`).
 */
export async function convertStoredValues(sql: postgres.Sql): Promise<StoredValueConversion> {
  const result: StoredValueConversion = { converted: 0, skipped: [] };
  const settings = await sql<{ key: string; value: unknown }[]>`
    SELECT key, value FROM settings WHERE jsonb_typeof(value) IN ('string', 'number') ORDER BY key`;
  for (const { key, value } of settings) {
    const typed = typedSettingValue(key, value);
    if (typed === value) continue;
    await convertRow(
      `setting ${key}`,
      result,
      () => sql`
        UPDATE settings SET value = ${JSON.stringify(typed)}::text::jsonb
        WHERE key = ${key} AND value = ${JSON.stringify(value)}::text::jsonb`,
    );
  }
  const roles = await sql<{ id: string; permissions: string }[]>`
    SELECT id, permissions FROM roles WHERE jsonb_typeof(permissions) = 'string' ORDER BY id`;
  for (const { id, permissions } of roles) {
    const list = tryParseJson(permissions);
    if (!Array.isArray(list)) {
      result.skipped.push(`permissions of role ${id}`);
      continue;
    }
    await convertRow(
      `permissions of role ${id}`,
      result,
      () => sql`
        UPDATE roles SET permissions = ${JSON.stringify(list)}::text::jsonb
        WHERE id = ${id} AND jsonb_typeof(permissions) = 'string'`,
    );
  }
  return result;
}
