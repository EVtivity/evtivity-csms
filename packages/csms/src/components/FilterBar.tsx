// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Filter } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { CountBadge } from '@/components/ui/count-badge';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

interface FilterPopoverProps {
  children: React.ReactNode;
  activeCount?: number;
  onClearAll?: (() => void) | undefined;
}

/**
 * Filter icon button that opens the filters, stacked, in a `Dialog`: the
 * filter button of `ListFilterBar`'s phone row. Pages use `ListFilterBar`.
 */
function FilterPopover({
  children,
  activeCount = 0,
  onClearAll,
}: FilterPopoverProps): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const showBadge = activeCount > 0;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={t('common.filters')}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
        className={cn('relative shrink-0', showBadge && 'border-primary text-link')}
      >
        <Filter className="h-4 w-4" />
        {showBadge && <CountBadge count={activeCount} tone="count" placement="corner" />}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent scrollable className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('common.filters')}</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3 [&_select]:w-full">{children}</DialogBody>
          {onClearAll != null && (
            <DialogFooter>
              <Button
                type="button"
                variant="link"
                disabled={activeCount === 0}
                onClick={() => {
                  onClearAll();
                  setOpen(false);
                }}
              >
                {t('common.clearAllFilters')}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

interface ListFilterBarProps {
  /** The search field, drawn in both rows. */
  search?: React.ReactNode;
  /** Visible label above the search in the `grid` layout. */
  searchLabel?: string;
  /** The filter fields: the desktop row, and the phone dialog unless `phoneFilters` is set. */
  filters: React.ReactNode;
  /** Filter fields for the phone dialog when they differ from `filters` (labels above inline fields). */
  phoneFilters?: React.ReactNode;
  /** Number of filters set: the badge on the phone filter button. */
  activeCount: number;
  /** Clears every filter; adds the Clear All Filters button to the phone dialog. */
  onClearAll?: (() => void) | undefined;
  /** The column visibility toggle: before the filter button on phones, at the end of the desktop row. */
  columns?: React.ReactNode;
  /**
   * `grid` (default): a toolbar card with labeled cells in a grid from `md`.
   * `inline`: unlabeled fields in a row, for the `filterBar` slot of `TabPanel` or `CardHeader`.
   */
  layout?: 'grid' | 'inline';
  /** Grid columns of the `grid` layout from `md` (for example `md:grid-cols-3`). */
  gridClassName?: string;
  className?: string;
}

/**
 * The list filter toolbar of every list page and tab. Below
 * `md` (768 px) a phone row holds the search, the column toggle and, always at
 * its right end, the filter button (the filters open in a dialog); from `md` the
 * filters show in the desktop row. Filter state stays in the page.
 */
export function ListFilterBar({
  search,
  searchLabel,
  filters,
  phoneFilters,
  activeCount,
  onClearAll,
  columns,
  layout = 'grid',
  gridClassName,
  className,
}: ListFilterBarProps): React.JSX.Element {
  const phoneRow = (
    <div
      className={cn('flex items-center gap-2 md:hidden', search == null && 'justify-end')}
      data-testid="filter-bar-phone"
    >
      {search != null && <div className="min-w-0 flex-1">{search}</div>}
      {columns}
      <FilterPopover activeCount={activeCount} onClearAll={onClearAll}>
        {phoneFilters ?? filters}
      </FilterPopover>
    </div>
  );

  if (layout === 'inline') {
    return (
      <div className={className}>
        {phoneRow}
        <div className="hidden md:flex md:flex-wrap md:items-center md:gap-2">
          {search}
          {filters}
          {columns}
        </div>
      </div>
    );
  }

  return (
    <div className={className}>
      {phoneRow}
      <div className="hidden items-end gap-4 md:flex">
        <div className={cn('grid flex-1 grid-cols-1 items-start gap-4', gridClassName)}>
          {search != null && (
            <div className="space-y-2">
              {searchLabel != null && <Label className="leading-6">{searchLabel}</Label>}
              {search}
            </div>
          )}
          {filters}
        </div>
        {columns}
      </div>
    </div>
  );
}
