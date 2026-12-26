// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { Link } from 'react-router';
import type { LinkProps } from 'react-router';
import { cn } from '@/lib/utils';

/**
 * `warning`: a card that asks for action (missing configuration), same layout as any card.
 * `ai`: a card that holds AI output (the dashboard Active Insights), on a soft brand gradient.
 */
export type CardTone = 'default' | 'warning' | 'ai';

const CARD_TONES: Record<CardTone, string> = {
  default: '',
  warning: 'border-warning/60',
  ai: 'border-primary/30 bg-linear-to-br from-primary/10 via-card to-info/10',
};

/** A thin left accent in a tone color, for a card that marks its kind (an automatic insight). */
export type CardAccent = 'info' | 'warning' | 'destructive' | 'success' | 'muted';

const CARD_ACCENTS: Record<CardAccent, string> = {
  info: 'border-l-4 border-l-info',
  warning: 'border-l-4 border-l-warning',
  destructive: 'border-l-4 border-l-destructive',
  success: 'border-l-4 border-l-success',
  muted: 'border-l-4 border-l-muted-foreground',
};

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  tone?: CardTone;
  accent?: CardAccent;
}

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, tone = 'default', accent, ...props }, ref) => (
    <div
      ref={ref}
      data-slot="card"
      className={cn(
        'rounded-lg border bg-card text-card-foreground shadow-xs',
        CARD_TONES[tone],
        accent != null && CARD_ACCENTS[accent],
        className,
      )}
      {...props}
    />
  ),
);
Card.displayName = 'Card';

/**
 * `stat`: the dashboard stat card header (title left, icon or badge right).
 * `actions`: a title, an optional description and actions on the right (under the
 * title on phones); the header `TabPanel` draws, for a plain `Card`.
 */
export type CardHeaderVariant = 'default' | 'stat' | 'actions';

const CARD_TITLE_VARIANTS: Record<Exclude<CardHeaderVariant, 'actions'>, string> = {
  default: 'text-2xl font-semibold leading-none tracking-tight',
  // A long label with no space ("Revenue/Session") wraps inside a narrow tile instead
  // of running past it: the title may shrink (min-w-0) and break anywhere.
  stat: 'hyphens-auto flex min-w-0 items-center gap-1 text-sm font-medium leading-tight tracking-tight [overflow-wrap:anywhere]',
};

interface CardTitleProps extends React.HTMLAttributes<HTMLHeadingElement> {
  variant?: Exclude<CardHeaderVariant, 'actions'>;
}

const CardTitle = React.forwardRef<HTMLHeadingElement, CardTitleProps>(
  ({ className, variant = 'default', ...props }, ref) => (
    <h3 ref={ref} className={cn(CARD_TITLE_VARIANTS[variant], className)} {...props} />
  ),
);
CardTitle.displayName = 'CardTitle';

const CardDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p ref={ref} className={cn('text-sm text-muted-foreground', className)} {...props} />
));
CardDescription.displayName = 'CardDescription';

const CARD_HEADER_VARIANTS: Record<Exclude<CardHeaderVariant, 'actions'>, string> = {
  default: 'flex flex-col gap-1.5 p-6',
  stat: 'flex flex-row items-center justify-between gap-2 space-y-0 p-6 pb-2',
};

/**
 * Where the actions of an `actions` header sit. `stacked` (default): under the title
 * on phones. `inline`: one compact control stays on the right at every width. `fill`:
 * as `stacked`, and from `sm` the actions take the rest of the title row. `wrap`: one
 * row that wraps, the title row holding `titleAside` (navigation, badges) beside the title.
 */
export type CardHeaderActionsPosition = 'stacked' | 'inline' | 'fill' | 'wrap';

const ACTIONS_HEADER: Record<CardHeaderActionsPosition, string> = {
  stacked: 'flex flex-col gap-3 p-6 sm:flex-row sm:items-center sm:justify-between',
  fill: 'flex flex-col gap-3 p-6 sm:flex-row sm:items-center sm:justify-between',
  inline: 'flex flex-row items-center justify-between gap-3 p-6',
  wrap: 'flex flex-row flex-wrap items-center justify-between gap-2 p-6',
};

/** A stacked or fill header with a filter bar: see `filterBar`. */
const FILTER_TITLE_ROW_HEADER =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-6 sm:flex sm:flex-row sm:items-center sm:justify-between sm:gap-2';

interface CardHeaderPlainProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'default' | 'stat' | undefined;
}

export interface CardHeaderActionsProps extends Omit<
  React.HTMLAttributes<HTMLDivElement>,
  'title' | 'children'
> {
  variant: 'actions';
  title?: React.ReactNode;
  /** One line of explanatory text under the title. */
  description?: React.ReactNode;
  /** Buttons, badges or filters on the right of the header. */
  actions?: React.ReactNode;
  actionsPosition?: CardHeaderActionsPosition | undefined;
  /** Extra classes for the actions row (`*:grow sm:*:grow-0`, `empty:hidden`). */
  actionsClassName?: string | undefined;
  /** Extra classes for the title (`text-base`). */
  titleClassName?: string | undefined;
  /** Items in the title row beside the title (`wrap` position): sibling navigation, badges. */
  titleAside?: React.ReactNode;
  /**
   * The inline `ListFilterBar`: at the right end of the title row on phones (right-aligned
   * without a title), after `actions` from `sm`.
   */
  filterBar?: React.ReactNode;
}

type CardHeaderProps = CardHeaderPlainProps | CardHeaderActionsProps;

const CardHeader = React.forwardRef<HTMLDivElement, CardHeaderProps>((props, ref) => {
  if (props.variant === 'actions') {
    const {
      variant,
      title,
      description,
      actions,
      actionsPosition = 'stacked',
      actionsClassName,
      titleClassName,
      titleAside,
      filterBar,
      className,
      ...rest
    } = props;
    const wrap = actionsPosition === 'wrap';
    const hasActions = actions != null && actions !== false;
    const hasFilterBar = filterBar != null && filterBar !== false;
    // Stacked headers keep the filter bar on the title row on phones: a two-column grid
    // below `sm` (title, filter bar; the actions on their own row), the usual row from `sm`.
    const filterOnTitleRow =
      hasFilterBar && (actionsPosition === 'stacked' || actionsPosition === 'fill');
    const filterBarNode = hasFilterBar ? (
      <div
        className={cn(
          'flex shrink-0 items-center gap-2',
          filterOnTitleRow ? 'col-start-2 row-start-1 justify-self-end' : 'ml-auto',
          // Under a description, center on the 24 px title line instead of the whole block.
          filterOnTitleRow &&
            title != null &&
            description != null &&
            'self-start -my-2 sm:my-0 sm:self-auto',
        )}
        data-testid="card-header-filter-bar"
      >
        {filterBar}
      </div>
    ) : null;
    const titleNode =
      title != null ? (
        <CardTitle className={cn(wrap && 'min-w-0 truncate', titleClassName)}>{title}</CardTitle>
      ) : null;
    return (
      <div
        ref={ref}
        data-variant={variant}
        className={cn(
          filterOnTitleRow ? FILTER_TITLE_ROW_HEADER : ACTIONS_HEADER[actionsPosition],
          className,
        )}
        {...rest}
      >
        {wrap ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {titleNode}
            {titleAside}
          </div>
        ) : (
          <div className={cn('min-w-0 space-y-1.5', actionsPosition === 'fill' && 'sm:shrink-0')}>
            {titleNode}
            {description != null && <CardDescription>{description}</CardDescription>}
          </div>
        )}
        {hasActions && (
          <div
            className={cn(
              'flex flex-wrap items-center gap-2',
              actionsPosition === 'inline' && 'shrink-0',
              actionsPosition === 'fill' && 'sm:min-w-0 sm:flex-1 sm:justify-end',
              filterOnTitleRow && 'col-span-2 sm:ml-auto',
              actionsClassName,
            )}
          >
            {actions}
            {!filterOnTitleRow && filterBarNode}
          </div>
        )}
        {(filterOnTitleRow || !hasActions) && filterBarNode}
      </div>
    );
  }
  const { className, variant = 'default', ...rest } = props;
  return <div ref={ref} className={cn(CARD_HEADER_VARIANTS[variant], className)} {...rest} />;
});
CardHeader.displayName = 'CardHeader';

/** `list`: no side or bottom padding, for a `CardList` whose rows run edge to edge. */
export type CardContentVariant = 'default' | 'list';

const CARD_CONTENT_VARIANTS: Record<CardContentVariant, string> = {
  default: 'p-6 pt-0',
  list: 'p-0',
};

interface CardContentProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: CardContentVariant;
}

const CardContent = React.forwardRef<HTMLDivElement, CardContentProps>(
  ({ className, variant = 'default', ...props }, ref) => (
    <div ref={ref} className={cn(CARD_CONTENT_VARIANTS[variant], className)} {...props} />
  ),
);
CardContent.displayName = 'CardContent';

/** `divided`: a border above and the content on the right ("View all"). */
export type CardFooterVariant = 'default' | 'divided';

const CARD_FOOTER_VARIANTS: Record<CardFooterVariant, string> = {
  default: 'flex items-center p-6 pt-0',
  divided: 'flex items-center justify-end border-t px-6 py-2',
};

interface CardFooterProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: CardFooterVariant;
}

const CardFooter = React.forwardRef<HTMLDivElement, CardFooterProps>(
  ({ className, variant = 'default', ...props }, ref) => (
    <div ref={ref} className={cn(CARD_FOOTER_VARIANTS[variant], className)} {...props} />
  ),
);
CardFooter.displayName = 'CardFooter';

/** Rows inside a card (`CardContent variant="list"`), divided by a border. */
const CardList = React.forwardRef<HTMLUListElement, React.HTMLAttributes<HTMLUListElement>>(
  ({ className, ...props }, ref) => (
    <ul ref={ref} className={cn('divide-y divide-border border-t', className)} {...props} />
  ),
);
CardList.displayName = 'CardList';

const CARD_LIST_ROW = 'flex items-start gap-3 px-6 py-3';

/** A row of a `CardList` that is not a link. */
const CardListItem = React.forwardRef<HTMLLIElement, React.LiHTMLAttributes<HTMLLIElement>>(
  ({ className, ...props }, ref) => (
    <li ref={ref} className={cn(CARD_LIST_ROW, className)} {...props} />
  ),
);
CardListItem.displayName = 'CardListItem';

/** A row of a `CardList` that opens a page: the whole row is the link. */
function CardListLink({ className, ...props }: LinkProps): React.JSX.Element {
  return (
    <li>
      <Link
        className={cn(
          CARD_LIST_ROW,
          'transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          className,
        )}
        {...props}
      />
    </li>
  );
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardDescription,
  CardContent,
  CardList,
  CardListItem,
  CardListLink,
};
