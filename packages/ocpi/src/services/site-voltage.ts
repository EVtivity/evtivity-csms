// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, inArray } from 'drizzle-orm';
import { db, panels } from '@evtivity/database';

/** Phase to phase voltages of older rows, as the phase to neutral voltage the panels hold now. */
const LINE_TO_NEUTRAL: Readonly<Record<number, number>> = { 208: 120, 480: 277 };

/**
 * The line to neutral voltage of each site's three-phase panels (120 for
 * 208Y/120, 277 for 480Y/277), for the `max_voltage` of its AC connectors.
 * A site without such a panel, or with different ones, has none.
 */
export async function siteLineToNeutral(siteIds: readonly string[]): Promise<Map<string, number>> {
  if (siteIds.length === 0) return new Map();
  const rows = await db
    .selectDistinct({ siteId: panels.siteId, voltageV: panels.voltageV })
    .from(panels)
    .where(and(inArray(panels.siteId, [...siteIds]), eq(panels.phases, 3)));
  const bySite = new Map<string, Set<number>>();
  for (const { siteId, voltageV } of rows) {
    const voltages = bySite.get(siteId) ?? new Set<number>();
    bySite.set(siteId, voltages.add(LINE_TO_NEUTRAL[voltageV] ?? voltageV));
  }
  return new Map(
    [...bySite].flatMap(([siteId, voltages]) => {
      const [voltage] = voltages;
      return voltages.size === 1 && voltage != null ? [[siteId, voltage] as const] : [];
    }),
  );
}
