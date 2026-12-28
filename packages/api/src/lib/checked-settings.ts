// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isDeepStrictEqual } from 'node:util';
import { like, sql } from 'drizzle-orm';
import { db, settings } from '@evtivity/database';

export interface SettingWrite {
  key: string;
  value: unknown;
}

export type SettingsTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = Pick<typeof db, 'select'>;

/** The settings of one group as stored, by key. */
export async function readSettingGroup(
  prefix: string,
  executor: Executor = db,
): Promise<Map<string, unknown>> {
  const rows = await executor
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(like(settings.key, `${prefix}%`));
  return new Map(rows.map((row) => [row.key, row.value]));
}

/** Tries of a save whose group another save changed between its check and its write. */
const MAX_TRIES = 5;

/**
 * Saves some fields of a settings group whose fields are checked together (SSO,
 * MFA, the mail server). `check` gets the group as stored and returns what to
 * write, or null when it refused and answered. The write happens only while the
 * group still holds what was checked, else the check runs again, so two saves
 * of different fields never leave a combination nobody checked.
 * `alongside` runs in the transaction of the write. Returns what
 * `check` returned with the values before the write, or null when it refused.
 */
export async function saveCheckedSettings<T extends { written: readonly SettingWrite[] }>(
  prefix: string,
  check: (stored: Map<string, unknown>) => Promise<T | null>,
  alongside?: (tx: SettingsTx, checked: T) => Promise<void>,
): Promise<(T & { before: Map<string, unknown> }) | null> {
  for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
    const stored = await readSettingGroup(prefix);
    const checked = await check(stored);
    if (checked == null) return null;
    const saved = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`evtivity:settings:${prefix}`}))`,
      );
      if (!isDeepStrictEqual(await readSettingGroup(prefix, tx), stored)) return false;
      for (const { key, value } of checked.written) {
        await tx
          .insert(settings)
          .values({ key, value })
          .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
      }
      await alongside?.(tx, checked);
      return true;
    });
    if (saved) return { ...checked, before: stored };
  }
  throw new Error(`The ${prefix} settings changed during every try to save them`);
}
