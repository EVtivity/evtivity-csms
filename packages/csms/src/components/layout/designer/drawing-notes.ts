// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The notes on a drawing behind the warning sign of the toolbar: the stations
// the drawing could not place, by reason, in the user's language.

import type { TFunction } from 'i18next';
import {
  stationIdOfViewId,
  type ReportCode,
  type ReportItem,
} from '@evtivity/lib/site-layout-design';

/** The most stations a note names; it counts the rest. */
const NAMED_MAX = 5;

export function drawingNotes(
  report: readonly ReportItem[],
  stations: ReadonlyArray<{ id: string; stationId: string }>,
  t: TFunction,
): string[] {
  const names = new Map(stations.map((s) => [s.id, s.stationId]));
  const byCode = new Map<ReportCode, Set<string>>();
  for (const r of report) {
    const id = stationIdOfViewId(r.refId);
    const of = byCode.get(r.code) ?? new Set<string>();
    byCode.set(r.code, of.add(names.get(id) ?? id));
  }
  return [...byCode].map(([code, found]) => {
    const all = [...found];
    const shown = all.slice(0, NAMED_MAX);
    const more = all.length - shown.length;
    if (more > 0) shown.push(t('layoutDesigner.browser.more', { count: more }));
    return t(`layoutDesigner.report.${code}`, { count: all.length, names: shown.join(', ') });
  });
}
