// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';

export interface SideListItem {
  value: string;
  label: string;
  /** A second, small line under the label (the technical name of an event). */
  hint?: string;
  /** Content after the label, outside the select button (a status dot, a switch). */
  trailing?: React.ReactNode;
  'data-testid'?: string;
}

export interface SideListGroup {
  title: string;
  items: SideListItem[];
}

interface SideListProps {
  /** The rows, or `groups` of rows under a small heading each. */
  items?: SideListItem[];
  groups?: SideListGroup[];
  value: string;
  onChange: (value: string) => void;
  'aria-label': string;
  className?: string;
}

/**
 * The list beside an editor that picks what the editor shows (a template
 * state, a notification event, a site, a language). Each row is a button with
 * `aria-current` on the selected one; a row's `trailing` content (a dot, a
 * switch) sits beside the button, so it never nests a control in a button.
 */
export function SideList({
  items,
  groups,
  value,
  onChange,
  'aria-label': ariaLabel,
  className,
}: SideListProps): React.JSX.Element {
  const row = (item: SideListItem): React.JSX.Element => {
    const selected = item.value === value;
    return (
      <li
        key={item.value}
        className={cn(
          'flex items-center gap-2 rounded-sm pr-2 transition-colors',
          selected ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
        )}
      >
        <button
          type="button"
          aria-current={selected ? 'true' : undefined}
          data-testid={item['data-testid']}
          className={cn(
            'min-w-0 flex-1 truncate rounded-sm p-2 text-left text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
            selected && 'font-medium',
          )}
          onClick={() => {
            onChange(item.value);
          }}
        >
          {item.label}
          {item.hint != null && (
            <span className="block truncate text-xs font-normal text-muted-foreground">
              {item.hint}
            </span>
          )}
        </button>
        {item.trailing}
      </li>
    );
  };
  return (
    <nav aria-label={ariaLabel} className={cn('space-y-1', className)}>
      {groups != null
        ? groups.map((group) => (
            <div key={group.title}>
              <p className="mt-2 rounded-sm border border-primary/10 bg-primary/5 px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-link/70">
                {group.title}
              </p>
              <ul className="mt-1 space-y-1">{group.items.map(row)}</ul>
            </div>
          ))
        : items != null && <ul className="space-y-1">{items.map(row)}</ul>}
    </nav>
  );
}
