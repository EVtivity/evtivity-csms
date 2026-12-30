// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export interface CheckboxListItem {
  id: string;
  label: string;
}

interface CheckboxListProps {
  items: CheckboxListItem[];
  /** The ids checked now. */
  value: string[];
  onChange: (ids: string[]) => void;
  /** Prefix of each checkbox id (`<idPrefix>-<item id>`). */
  idPrefix: string;
  invalid?: boolean;
  /** Muted line shown while the list has no item. */
  emptyText?: string;
  'aria-label'?: string;
  /** The id of the error line (`FieldError`), so a screen reader reads it with the list. */
  'aria-describedby'?: string | undefined;
  'data-testid'?: string;
}

/**
 * A short scrolling box of checkboxes that picks several items of one list
 * (the sites a tariff or an RFID card is limited to). At most 12rem high.
 */
export function CheckboxList({
  items,
  value,
  onChange,
  idPrefix,
  invalid = false,
  emptyText,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  'data-testid': testId,
}: CheckboxListProps): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      data-testid={testId}
      className={cn(
        'max-h-48 space-y-2 overflow-y-auto rounded-md border p-3',
        invalid ? 'border-destructive' : 'border-border',
      )}
    >
      {items.length === 0 && emptyText != null && (
        <p className="text-xs text-muted-foreground">{emptyText}</p>
      )}
      {items.map((item) => {
        const id = `${idPrefix}-${item.id}`;
        return (
          <div key={item.id} className="flex items-center gap-2">
            <Checkbox
              id={id}
              checked={value.includes(item.id)}
              onChange={(e) => {
                onChange(
                  e.target.checked
                    ? [...value, item.id]
                    : value.filter((other) => other !== item.id),
                );
              }}
            />
            <Label htmlFor={id}>{item.label}</Label>
          </div>
        );
      })}
    </div>
  );
}
