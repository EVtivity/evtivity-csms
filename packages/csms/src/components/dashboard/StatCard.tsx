// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The dashboard stat card and the stat row it sits in, shared by every stat
// row of the Dashboard (Live, Historical, Trend, the fleet and finance cards).

import { Children, Fragment, isValidElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StatTile, StatTileRowContext, type StatTileTone } from '@/components/ui/stat-tile';
import type { QueryState } from '@/components/charts/ChartBody';
import { parseValue, formatParsedValue } from '@/lib/animated-value';

export { STAT_VALUE_CLASS } from '@/components/ui/stat-tile';

/**
 * The most columns a stat row may use from each breakpoint up: values need room.
 * Seven from xl serves only a row of seven cards (every other count in use takes
 * six columns or fewer): the Live station row, whose values are short counts and
 * percentages.
 */
const STAT_GRID_MAX_COLUMNS = [
  ['', 2],
  ['md:', 3],
  ['lg:', 4],
  ['xl:', 7],
] as const;

/** Full class names, so Tailwind finds every one in the source. */
const GRID_COLS: Record<string, Record<number, string>> = {
  '': { 1: 'grid-cols-1', 2: 'grid-cols-2' },
  'md:': { 1: 'md:grid-cols-1', 2: 'md:grid-cols-2', 3: 'md:grid-cols-3' },
  'lg:': { 1: 'lg:grid-cols-1', 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-4' },
  'xl:': {
    1: 'xl:grid-cols-1',
    2: 'xl:grid-cols-2',
    3: 'xl:grid-cols-3',
    4: 'xl:grid-cols-4',
    5: 'xl:grid-cols-5',
    6: 'xl:grid-cols-6',
    7: 'xl:grid-cols-7',
  },
};

/** Full class names of the last card's span, so Tailwind finds every one in the source. */
const LAST_SPAN: Record<string, Record<number, string>> = {
  '': { 1: '[&>*:last-child]:col-span-1', 2: '[&>*:last-child]:col-span-2' },
  'md:': {
    1: 'md:[&>*:last-child]:col-span-1',
    2: 'md:[&>*:last-child]:col-span-2',
    3: 'md:[&>*:last-child]:col-span-3',
  },
  'lg:': {
    1: 'lg:[&>*:last-child]:col-span-1',
    2: 'lg:[&>*:last-child]:col-span-2',
    3: 'lg:[&>*:last-child]:col-span-3',
    4: 'lg:[&>*:last-child]:col-span-4',
  },
  'xl:': {
    1: 'xl:[&>*:last-child]:col-span-1',
    2: 'xl:[&>*:last-child]:col-span-2',
    3: 'xl:[&>*:last-child]:col-span-3',
    4: 'xl:[&>*:last-child]:col-span-4',
    5: 'xl:[&>*:last-child]:col-span-5',
    6: 'xl:[&>*:last-child]:col-span-6',
    7: 'xl:[&>*:last-child]:col-span-7',
  },
};

/**
 * The columns of a stat row at each breakpoint. From md up: the most that
 * divide the card count, so every row is full. On phones: two columns side by
 * side, 50/50 (one for a single card). A count with no divisor that fits (5 or
 * 7 cards from md) takes the most columns that fit instead, and the last card
 * spans the rest of its row (`statGridLastSpans`, as an odd last card does on
 * phones), so no row ends with an empty cell and the cards never fall back to
 * one full-width column (owner decision 2026-11-13).
 */
export function statGridColumns(count: number): number[] {
  const n = Math.max(1, count);
  return STAT_GRID_MAX_COLUMNS.map(([prefix, max]) => {
    const fit = Math.min(max, n);
    if (prefix === '') return fit;
    let cols = fit;
    while (n % cols !== 0) cols -= 1;
    return cols > 1 ? cols : fit;
  });
}

/** The columns the last card of a stat row spans at each breakpoint (1: its own cell). */
export function statGridLastSpans(count: number): number[] {
  const n = Math.max(1, count);
  return statGridColumns(n).map((cols) => {
    const rest = n % cols;
    return rest === 0 ? 1 : cols - rest + 1;
  });
}

/** Grid classes of a stat row by its card count (`statGridColumns`, `statGridLastSpans`). */
export function statGridClass(count: number): string {
  const classes = ['grid', 'gap-4'];
  let previous = 0;
  statGridColumns(count).forEach((cols, i) => {
    const prefix = STAT_GRID_MAX_COLUMNS[i]?.[0] ?? '';
    if (cols !== previous) classes.push(GRID_COLS[prefix]?.[cols] ?? '');
    previous = cols;
  });
  let previousSpan = 1;
  statGridLastSpans(count).forEach((span, i) => {
    const prefix = STAT_GRID_MAX_COLUMNS[i]?.[0] ?? '';
    if (span !== previousSpan) classes.push(LAST_SPAN[prefix]?.[span] ?? '');
    previousSpan = span;
  });
  return classes.join(' ');
}

/** The cards a row renders: a fragment around some of them counts each card, not one. */
export function statCardCount(children: React.ReactNode): number {
  return Children.toArray(children).reduce<number>((count, child) => {
    if (isValidElement<{ children?: React.ReactNode }>(child) && child.type === Fragment) {
      return count + statCardCount(child.props.children);
    }
    return count + 1;
  }, 0);
}

/**
 * A row of stat cards laid out by `statGridClass` (every dashboard stat row). Its
 * tiles are three-row subgrids (`StatTileRowContext`): one height per row of cards,
 * titles at the top, values on one line, hints level.
 */
export function StatGrid({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <StatTileRowContext value={true}>
      <div className={statGridClass(statCardCount(children))} data-testid="stat-grid">
        {children}
      </div>
    </StatTileRowContext>
  );
}

export function useAnimatedValue(value: string | number): string {
  const { i18n } = useTranslation();
  const parsed = parseValue(value, i18n.language);
  const { num } = parsed;
  const [display, setDisplay] = useState(num);
  const prevRef = useRef(num);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    const from = prevRef.current;
    const to = num;
    prevRef.current = to;

    if (from === to) return;

    const duration = 400;
    const start = performance.now();

    function tick(now: number): void {
      const elapsed = now - start;
      const progress = Math.min(elapsed / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(from + (to - from) * eased);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick);
      }
    }

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafRef.current);
    };
  }, [num]);

  return formatParsedValue(parsed, display, i18n.language);
}

export function StatCard({
  title,
  value,
  info,
  dayDelta,
  deltaLabel,
  positiveIsGood = true,
  extra,
  state,
  tone,
  linkTo,
  linkLabel,
}: {
  title: string;
  value: string | number;
  info?: string;
  dayDelta?: number | null | undefined;
  deltaLabel?: string | undefined;
  positiveIsGood?: boolean | undefined;
  /** A muted line under the value. */
  extra?: React.ReactNode;
  /** The query behind the value: its loading mark or load error replace the value. */
  state?: QueryState | undefined;
  tone?: StatTileTone | undefined;
  /** The list behind the stat: the whole card links to it (`StatTile` `linkTo`). */
  linkTo?: string | undefined;
  /** Screen-reader text naming where the card leads (`StatTile` `linkLabel`). */
  linkLabel?: string | undefined;
}): React.JSX.Element {
  const animated = useAnimatedValue(value);
  const delta = dayDelta ?? null;
  return (
    <StatTile
      label={title}
      value={animated}
      info={info}
      tone={tone}
      hint={extra}
      state={state}
      linkTo={linkTo}
      linkLabel={linkLabel}
      delta={delta == null ? null : { value: delta, range: deltaLabel ?? '', positiveIsGood }}
    />
  );
}
