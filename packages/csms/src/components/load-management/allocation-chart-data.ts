// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import type { LoadAllocationReason } from '@evtivity/load-rules/load-allocation-reasons';

type AllocationReplyState = 'accepted' | 'rejected' | 'not_sent' | 'no_reply' | 'pending';

/** One point of an allocation step series, as the series route returns it. */
export interface AllocationPoint {
  t: string;
  limitKw: number;
  reason: LoadAllocationReason;
  reply: AllocationReplyState;
  /** A raise not sent while it waits for a meter reading from these stations. */
  awaitingReadingFrom?: string[];
  /** An accepted lowered EVSE limit no meter reading proves yet. */
  awaitingReading?: true;
}

/** The reply of a point: "Accepted", "Not sent: waiting for a reading from CS-1", ... */
export function allocationReplyText(
  t: TFunction,
  point: Pick<AllocationPoint, 'reply' | 'awaitingReadingFrom' | 'awaitingReading'>,
): string {
  if (point.reply === 'not_sent' && (point.awaitingReadingFrom ?? []).length > 0) {
    return t('loadManagement.replyStates.not_sent_awaiting_reading', {
      stations: (point.awaitingReadingFrom ?? []).join(', '),
    });
  }
  if (point.reply === 'accepted' && point.awaitingReading === true) {
    return t('loadManagement.replyStates.accepted_awaiting_reading');
  }
  return t(`loadManagement.replyStates.${point.reply}`);
}

export interface AllocationSeriesItem {
  key: string;
  scope: 'station' | 'evse';
  stationId: string | null;
  stationOcppId: string;
  unitName: string | null;
  evseNumber: number | null;
  points: AllocationPoint[];
}

export interface AllocationSeriesResponse {
  series: AllocationSeriesItem[];
  references: {
    siteLimitKw: number | null;
    panels: { id: string; name: string; kw: number }[];
    transformers: { id: string; name: string; kw: number }[];
  };
  truncated: boolean;
}

interface ChartSeries {
  name: string;
  other: boolean;
  data: { x: number; y: number }[];
  /** The point behind each data index (null: the held value at the range end, or "Other"). */
  points: (AllocationPoint | null)[];
}

/** The least lead before the first limit above 0, so its step is not on the axis edge. */
const CHART_START_LEAD_MS = 5 * 60_000;

/**
 * Where the time axis starts (owner request 2026-12-03): shortly before the first limit
 * above 0 in the range, so a site that charged only in its last minutes is not drawn as a
 * thin band at the right edge; the range start when no limit was above 0. The lead is a
 * tenth of the span shown, at least 5 minutes.
 */
export function chartStartMs(
  series: readonly { data: readonly { x: number; y: number }[] }[],
  rangeStartMs: number,
  endMs: number,
): number {
  let first = Number.POSITIVE_INFINITY;
  for (const s of series) {
    for (const p of s.data) if (p.y > 0 && p.x < first) first = p.x;
  }
  if (!Number.isFinite(first) || first <= rangeStartMs) return rangeStartMs;
  const lead = Math.max(CHART_START_LEAD_MS, (endMs - first) / 10);
  return Math.max(rangeStartMs, first - lead);
}

/** The label of a series: the station, then the unit, then the EVSE. */
export function seriesLabel(item: AllocationSeriesItem, evseLabel: (n: number) => string): string {
  const parts = [item.stationOcppId];
  if (item.unitName != null) parts.push(item.unitName);
  if (item.evseNumber != null) parts.push(evseLabel(item.evseNumber));
  return parts.join(' / ');
}

/** The step value of a series at `ms`: its last point at or before it, else null. */
function valueAt(points: readonly AllocationPoint[], ms: number): number | null {
  let value: number | null = null;
  for (const p of points) {
    if (new Date(p.t).getTime() > ms) break;
    value = p.limitKw;
  }
  return value;
}

/** The highest limit a series sent in the range. */
function peakKw(item: AllocationSeriesItem): number {
  return item.points.reduce((max, p) => Math.max(max, p.limitKw), 0);
}

/**
 * The chart series: one step line per station and EVSE series, each held to the
 * range end; past `maxSeries` the series with the highest peak limits are named
 * (ties in route order) and the rest are summed into one "Other" step line.
 */
export function buildAllocationChartData(
  items: readonly AllocationSeriesItem[],
  endMs: number,
  labelOf: (item: AllocationSeriesItem) => string,
  otherLabel: string,
  maxSeries: number,
): ChartSeries[] {
  const toSeries = (item: AllocationSeriesItem): ChartSeries => {
    const data = item.points.map((p) => ({ x: new Date(p.t).getTime(), y: p.limitKw }));
    const points: (AllocationPoint | null)[] = [...item.points];
    const last = item.points.at(-1);
    if (last != null && new Date(last.t).getTime() < endMs) {
      data.push({ x: endMs, y: last.limitKw });
      points.push(null);
    }
    return { name: labelOf(item), other: false, data, points };
  };
  if (items.length <= maxSeries) return items.map(toSeries);
  const ranked = items
    .map((item, index) => ({ item, index, peak: peakKw(item) }))
    .sort((a, b) => b.peak - a.peak || a.index - b.index);
  const named = ranked
    .slice(0, maxSeries - 1)
    .sort((a, b) => a.index - b.index)
    .map((r) => toSeries(r.item));
  const rest = ranked.slice(maxSeries - 1).map((r) => r.item);
  const times = [
    ...new Set(rest.flatMap((item) => item.points.map((p) => new Date(p.t).getTime()))),
    endMs,
  ].sort((a, b) => a - b);
  const data = times.map((x) => ({
    x,
    y: rest.reduce((sum, item) => sum + (valueAt(item.points, x) ?? 0), 0),
  }));
  return [...named, { name: otherLabel, other: true, data, points: data.map(() => null) }];
}
