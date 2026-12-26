// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';
import { Checkbox, type CheckboxProps } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

export interface CheckboxFieldProps extends Omit<CheckboxProps, 'id'> {
  /** The checkbox id; the label names it. */
  id: string;
  label: React.ReactNode;
  /** The help sentence under the row ("Check this ..."), named by `aria-describedby`. */
  help?: React.ReactNode;
  /** The help sentence id when another field also reads it. */
  helpId?: string | undefined;
  /** Classes of the label text (`font-normal` in a list of options). */
  labelClassName?: string | undefined;
  /** Layout classes of the row (margin), never colors or size. */
  rowClassName?: string | undefined;
}

/**
 * A yes or no field of a form (`frontend/ui.md`, "Yes/no controls"): the
 * checkbox and its label in one row, the help sentence under it.
 */
export function CheckboxField({
  id,
  label,
  help,
  helpId,
  labelClassName,
  rowClassName,
  ...checkbox
}: CheckboxFieldProps): React.JSX.Element {
  const descriptionId = help != null ? (helpId ?? `${id}-help`) : undefined;
  const row = (
    <div className={cn('flex items-center gap-2', rowClassName)}>
      <Checkbox id={id} aria-describedby={descriptionId} {...checkbox} />
      <Label htmlFor={id} className={labelClassName}>
        {label}
      </Label>
    </div>
  );
  if (help == null) return row;
  return (
    <div className="space-y-1.5">
      {row}
      <p id={descriptionId} className="text-xs text-muted-foreground">
        {help}
      </p>
    </div>
  );
}
