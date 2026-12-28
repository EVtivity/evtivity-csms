// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SettingWrite } from '../../lib/checked-settings.js';

/**
 * `lib/checked-settings.ts` for route tests with a queued database mock: one
 * read of the group, the check of the route, and the writes in a transaction.
 * The lock and the second look at the group have their own test
 * (`checked-settings.test.ts`).
 */
export function checkedSettingsMock() {
  return {
    saveCheckedSettings: async (
      _prefix: string,
      check: (
        stored: Map<string, unknown>,
      ) => Promise<({ written: SettingWrite[] } & Record<string, unknown>) | null>,
    ) => {
      const { db, settings } = await import('@evtivity/database');
      const rows = (await db.select().from(settings)) as SettingWrite[];
      const before = new Map(rows.map((row) => [row.key, row.value]));
      const checked = await check(before);
      if (checked == null) return null;
      await db.transaction(async (tx) => {
        for (const { key, value } of checked.written) {
          await tx
            .insert(settings)
            .values({ key, value })
            .onConflictDoUpdate({ target: settings.key, set: { value } });
        }
      });
      return { ...checked, before };
    },
  };
}
