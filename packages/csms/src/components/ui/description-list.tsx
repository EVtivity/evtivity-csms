// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createContext, useContext } from 'react';
import { cn } from '@/lib/utils';

/**
 * The layouts of a label and value list:
 * - `inline`: label above value on phones, a label column and a value column from `sm`.
 * - `grid`: label over value tiles, one column on phones, `columns` columns from `md`,
 *   values `font-medium` (the Details cards of detail pages).
 * - `rows`: label beside value at every width (popups, small cards).
 * - `bar`: `Label: value` pairs in one wrapping line (progress summaries).
 */
export type DescriptionLayout = 'inline' | 'grid' | 'rows' | 'bar';

const LayoutContext = createContext<DescriptionLayout>('inline');

const LIST_CLASS: Record<DescriptionLayout, string> = {
  inline: 'grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr] sm:gap-y-2',
  grid: 'grid grid-cols-1 gap-4 text-sm',
  rows: 'grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm',
  bar: 'flex flex-wrap gap-x-6 gap-y-1 text-sm',
};

export function DescriptionList({
  layout = 'inline',
  columns = 2,
  className,
  ...props
}: React.HTMLAttributes<HTMLDListElement> & {
  layout?: DescriptionLayout;
  /** Columns of the `grid` layout from `md`. */
  columns?: 2 | 3;
}): React.JSX.Element {
  return (
    <LayoutContext.Provider value={layout}>
      <dl
        className={cn(
          LIST_CLASS[layout],
          layout === 'grid' && (columns === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'),
          className,
        )}
        {...props}
      />
    </LayoutContext.Provider>
  );
}

export function DescriptionItem({
  label,
  children,
  span,
  align,
  className,
  labelClassName,
  valueClassName,
  testId,
  valueTestId,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  /** `2` spans both columns of the `grid` layout; in `inline` the value stands under its label, over the full width. */
  span?: 2;
  /** `end` right-aligns the value with tabular digits (amounts and counts). */
  align?: 'end';
  className?: string;
  labelClassName?: string;
  valueClassName?: string;
  testId?: string;
  valueTestId?: string;
}): React.JSX.Element {
  const layout = useContext(LayoutContext);
  const end = align === 'end' && 'text-right tabular-nums';
  const valueClass: Record<DescriptionLayout, string> = {
    inline: 'mb-2 min-w-0 wrap-anywhere sm:mb-0',
    grid: 'min-w-0 font-medium wrap-anywhere',
    rows: 'min-w-0 wrap-anywhere',
    bar: 'font-medium',
  };
  return (
    <div
      className={cn(
        layout === 'grid' ? 'min-w-0' : layout === 'bar' ? 'flex items-baseline gap-1' : 'contents',
        layout === 'grid' && span === 2 && 'md:col-span-2',
        layout === 'inline' && span === 2 && 'block space-y-1 sm:col-span-2',
        className,
      )}
      data-testid={testId}
    >
      <dt
        className={cn(
          'text-muted-foreground',
          layout === 'bar' && "after:content-[':']",
          labelClassName,
        )}
      >
        {label}
      </dt>
      <dd className={cn(valueClass[layout], end, valueClassName)} data-testid={valueTestId}>
        {children}
      </dd>
    </div>
  );
}
