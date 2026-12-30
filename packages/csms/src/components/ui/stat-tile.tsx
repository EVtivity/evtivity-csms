// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createContext, Fragment, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpRight } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { HelpTip } from '@/components/ui/help-tip';
import { Tooltip } from '@/components/ui/tooltip';
import { formatPercentChange } from '@/lib/formatting';
import { cn } from '@/lib/utils';

/**
 * A stat value stays on one line, so its size follows the card, not the viewport:
 * the card content is a size container (text-base, text-lg from 6.5rem, text-2xl
 * from 9rem of content width).
 */
export const STAT_VALUE_CLASS =
  'text-base @min-[6.5rem]:text-lg @min-[9rem]:text-2xl font-bold whitespace-nowrap';

/** The same for a long value ("831.257,31 US$"), which needs a wider card for each size. */
const STAT_LONG_VALUE_CLASS =
  'text-sm @min-[8.5rem]:text-base @min-[9.5rem]:text-lg @min-[12.5rem]:text-2xl font-bold whitespace-nowrap';

/** From this many characters on a value is long. */
const LONG_VALUE_CHARS = 13;

/**
 * A label breaks after a slash ("Revenue/" "Session"), which a browser does not do by itself: in a
 * narrow tile it broke inside the word. One element, since the title lays out its children in a row.
 */
function breakableLabel(label: React.ReactNode): React.ReactNode {
  if (typeof label !== 'string' || !label.includes('/')) return label;
  return (
    <span className="min-w-0">
      {label.split('/').map((part, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              /<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/**
 * True inside a row of stat tiles (the Dashboard `StatGrid`): each tile then spans
 * three rows of the row's grid as a subgrid (header, value, hint), so every tile of
 * a row has one height, the titles start at the top, the values share a line and
 * the hints start level, whatever wraps in a neighbour.
 */
export const StatTileRowContext = createContext(false);

/** The Card classes of a tile in a `StatTileRowContext` row: three subgrid rows. */
export const STAT_TILE_ROW_CLASS =
  'row-span-3 grid grid-rows-subgrid grid-cols-[minmax(0,1fr)] gap-0';

export type StatTileTone = 'default' | 'success' | 'warning' | 'destructive' | 'muted';

const TONE: Record<StatTileTone, string> = {
  default: '',
  success: 'text-success',
  warning: 'text-warning-text',
  destructive: 'text-destructive',
  muted: 'text-muted-foreground',
};

/** The change of a stat since the comparison day, drawn as an arrow beside the value. */
export interface StatTileDelta {
  /** The change in percent (0: no change). */
  value: number;
  /** The compared period, in the arrow's tooltip ("today vs yesterday"). */
  range: string;
  /** A rise is good (green) unless false (faults: a rise is red). */
  positiveIsGood?: boolean | undefined;
}

/** The query behind the value: its loading mark or load error (with Retry) replace the value. */
export interface StatTileState {
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
}

interface StatTileProps {
  /** The stat name, in the stat card header. */
  label: React.ReactNode;
  value: React.ReactNode;
  /** The value color. */
  tone?: StatTileTone | undefined;
  /** An icon on the right of the header. */
  icon?: React.ReactNode;
  /** A help text behind an info icon beside the label. */
  info?: React.ReactNode;
  /** A small muted line under the value (a count, a note). */
  hint?: React.ReactNode;
  /** The day-over-day change arrow beside the value; none when null. */
  delta?: StatTileDelta | null | undefined;
  /** The query state of the value. */
  state?: StatTileState | undefined;
  /** Content under the value and hint, such as a sparkline. */
  children?: React.ReactNode;
  /**
   * The list this stat counts: the whole tile becomes one link to it (hover and
   * focus ring on the tile, a small arrow in the header corner, no visible link text).
   */
  linkTo?: string | undefined;
  /**
   * Screen-reader text after the label in the link's name ("View Invoices"), so the
   * name says where the tile leads. Never shown.
   */
  linkLabel?: string | undefined;
  /**
   * The stat filters the list beside it: the whole tile is one toggle button, pressed while
   * `selected`. Not together with `linkTo`.
   */
  onSelect?: (() => void) | undefined;
  selected?: boolean | undefined;
  className?: string | undefined;
  testId?: string | undefined;
}

function DeltaArrow({ value, range, positiveIsGood = true }: StatTileDelta): React.JSX.Element {
  const { t } = useTranslation();
  const isPositive = value > 0;
  const isNegative = value < 0;
  const isGood = positiveIsGood ? isPositive : isNegative;
  const isBad = positiveIsGood ? isNegative : isPositive;
  const text =
    value === 0
      ? t('dashboard.deltaNoChange', { range })
      : t('dashboard.deltaChange', {
          value: formatPercentChange(value, 1),
          range,
        });
  const Icon = isPositive ? ArrowUp : isNegative ? ArrowDown : ArrowRight;
  return (
    <Tooltip
      content={<div className="whitespace-nowrap">{text}</div>}
      triggerClassName="cursor-help"
    >
      <span
        className={cn(
          // Above a linked tile's link layer, so its tooltip still opens.
          'relative z-10 inline-flex cursor-default items-center',
          isGood ? 'text-success' : isBad ? 'text-destructive' : 'text-muted-foreground',
        )}
        data-testid="stat-delta"
      >
        <Icon className="h-4 w-4" />
      </span>
    </Tooltip>
  );
}

/**
 * A stat tile: a muted label over a bold
 * value, always in the shared `Card` with the `stat` header. With `linkTo` the whole
 * tile is one link: the label is the link and its `after:` layer covers the card, so
 * the info and delta tooltips and a Retry button sit above it (`relative z-10`). With
 * `onSelect` the label is a toggle button with the same layer.
 */
export function StatTile({
  label,
  value,
  tone = 'default',
  icon,
  info,
  hint,
  delta,
  state,
  children,
  linkTo,
  linkLabel,
  onSelect,
  selected = false,
  className,
  testId,
}: StatTileProps): React.JSX.Element {
  const inRow = useContext(StatTileRowContext);
  const linked = linkTo != null;
  const name = breakableLabel(label);
  const valueClass =
    typeof value === 'string' && value.length >= LONG_VALUE_CHARS
      ? STAT_LONG_VALUE_CLASS
      : STAT_VALUE_CLASS;
  const arrow = linked ? (
    <ArrowUpRight
      aria-hidden="true"
      data-testid="stat-tile-link-arrow"
      className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
    />
  ) : null;
  return (
    <Card
      className={cn(
        inRow ? STAT_TILE_ROW_CLASS : 'flex flex-col',
        linked &&
          'group relative transition-colors hover:bg-accent has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring',
        onSelect != null &&
          'relative transition-colors hover:bg-accent has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ring',
        selected && 'border-primary ring-1 ring-primary',
        className,
      )}
      data-testid={testId}
    >
      <CardHeader variant="stat" className={cn(inRow && 'self-start')}>
        <CardTitle variant="stat">
          {linked ? (
            <Link
              to={linkTo}
              className="focus-visible:outline-hidden after:absolute after:inset-0 after:rounded-lg"
            >
              {name}
              {linkLabel != null && <span className="sr-only">{`, ${linkLabel}`}</span>}
            </Link>
          ) : onSelect != null ? (
            <button
              type="button"
              aria-pressed={selected}
              onClick={onSelect}
              className="cursor-pointer text-left focus-visible:outline-hidden after:absolute after:inset-0 after:rounded-lg"
            >
              {name}
            </button>
          ) : (
            name
          )}
          {info != null && (
            <span className="relative z-10 inline-flex">
              <HelpTip
                content={<div className="max-w-56">{info}</div>}
                label={typeof info === 'string' ? info : undefined}
              />
            </span>
          )}
        </CardTitle>
        {icon != null && arrow != null ? (
          <div className="flex shrink-0 items-center gap-2">
            {icon}
            {arrow}
          </div>
        ) : (
          (icon ?? arrow)
        )}
      </CardHeader>
      <CardContent className="@container pb-0">
        {state?.isLoading === true ? (
          <LoadingState />
        ) : state?.isError === true ? (
          <div className="relative z-10">
            <ErrorState onRetry={state.onRetry} />
          </div>
        ) : delta == null ? (
          <p className={cn(valueClass, TONE[tone])}>{value}</p>
        ) : (
          // The arrow wraps below the value when the card is too narrow.
          <div className={cn(valueClass, 'flex flex-wrap items-center gap-x-2')}>
            <span className={TONE[tone]}>{value}</span>
            <DeltaArrow {...delta} />
          </div>
        )}
      </CardContent>
      {/* The third row: hint and extra content, empty while the value loads or failed. */}
      <div className="px-6 pb-6" data-slot="stat-tile-footer">
        {state?.isLoading !== true && state?.isError !== true && (
          <>
            {hint != null && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
            {children != null && <div className="mt-2 space-y-2">{children}</div>}
          </>
        )}
      </div>
    </Card>
  );
}
