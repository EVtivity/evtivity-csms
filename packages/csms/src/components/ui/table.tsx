// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useScrollEdges } from '@/hooks/use-scroll-edges';
import { cn } from '@/lib/utils';

/** The shade at an edge the table can scroll toward: the sign that more columns follow. */
const EDGE_SHADE = 'pointer-events-none absolute inset-y-0 z-10 w-6 to-transparent';

/** Scrolls sideways in its own box, with a shade at each edge that hides columns. */
const Table = React.forwardRef<HTMLTableElement, React.HTMLAttributes<HTMLTableElement>>(
  ({ className, ...props }, ref) => {
    const scrollRef = React.useRef<HTMLDivElement>(null);
    const edges = useScrollEdges(scrollRef);
    React.useLayoutEffect(() => {
      const box = scrollRef.current;
      if (box == null) return undefined;
      const measure = (): void => {
        box.style.setProperty('--table-view', `${String(box.clientWidth)}px`);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return undefined;
      const observer = new ResizeObserver(measure);
      observer.observe(box);
      return () => {
        observer.disconnect();
      };
    }, []);
    return (
      <div className="relative w-full min-w-0">
        {/* `relative`: an `sr-only` text (absolute) in a far column scrolls with the box, else it
            widens the page. */}
        <div ref={scrollRef} className="relative w-full overflow-auto">
          <table ref={ref} className={cn('w-full caption-bottom text-sm', className)} {...props} />
        </div>
        {edges.left && (
          <div
            aria-hidden="true"
            data-testid="table-more-left"
            className={cn(EDGE_SHADE, 'left-0 bg-linear-to-r from-foreground/20')}
          />
        )}
        {edges.right && (
          <div
            aria-hidden="true"
            data-testid="table-more-right"
            className={cn(EDGE_SHADE, 'right-0 bg-linear-to-l from-foreground/20')}
          />
        )}
      </div>
    );
  },
);
Table.displayName = 'Table';

const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <thead ref={ref} className={cn('[&_tr]:border-b', className)} {...props} />
));
TableHeader.displayName = 'TableHeader';

const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tbody ref={ref} className={cn('[&_tr:last-child]:border-b-0', className)} {...props} />
));
TableBody.displayName = 'TableBody';

const TableFooter = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tfoot
    ref={ref}
    className={cn('border-t bg-muted/50 font-medium last:[&>tr]:border-b-0', className)}
    {...props}
  />
));
TableFooter.displayName = 'TableFooter';

const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => (
    <tr
      ref={ref}
      className={cn(
        'border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted',
        className,
      )}
      {...props}
    />
  ),
);
TableRow.displayName = 'TableRow';

const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    className={cn(
      'h-12 px-4 text-left align-middle whitespace-nowrap font-medium text-muted-foreground has-[[role=checkbox]]:pr-0',
      className,
    )}
    {...props}
  />
));
TableHead.displayName = 'TableHead';

const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <td
    ref={ref}
    className={cn('p-4 align-middle whitespace-nowrap has-[[role=checkbox]]:pr-0', className)}
    {...props}
  />
));
TableCell.displayName = 'TableCell';

const TableCaption = React.forwardRef<
  HTMLTableCaptionElement,
  React.HTMLAttributes<HTMLTableCaptionElement>
>(({ className, ...props }, ref) => (
  <caption ref={ref} className={cn('mt-4 text-sm text-muted-foreground', className)} {...props} />
));
TableCaption.displayName = 'TableCaption';

/**
 * A row over every column whose content belongs to no column (a state, the details of a row). It
 * is as wide as the visible part of the table and stays there while the table scrolls sideways:
 * centered in a table wider than a phone it was out of view.
 */
function WholeTableRow({
  colSpan,
  dense = false,
  className,
  children,
}: {
  colSpan: number;
  /** The smaller cell padding of the details of a row. */
  dense?: boolean;
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <TableRow className={cn('hover:bg-transparent', className)}>
      <TableCell colSpan={colSpan} className={dense ? 'p-3' : undefined}>
        <div
          className={cn(
            'sticky whitespace-normal',
            dense
              ? 'left-3 w-[calc(var(--table-view,100%_+_1.5rem)-1.5rem)]'
              : 'left-4 w-[calc(var(--table-view,100%_+_2rem)-2rem)]',
          )}
        >
          {children}
        </div>
      </TableCell>
    </TableRow>
  );
}

/**
 * The detail row under an expanded log row: one muted cell over every column
 * (JSON, error details, request metadata).
 */
function ExpandedTableRow({
  colSpan,
  children,
}: {
  colSpan: number;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <WholeTableRow dense colSpan={colSpan} className="bg-muted/30 hover:bg-muted/30">
      {children}
    </WholeTableRow>
  );
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
  ExpandedTableRow,
  WholeTableRow,
};
