// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';
import { Radio, type RadioProps } from '@/components/ui/radio';
import { Label } from '@/components/ui/label';

export interface RadioFieldProps extends Omit<RadioProps, 'id'> {
  /** The radio id; the label names it. */
  id: string;
  label: React.ReactNode;
  /** The help sentence under the row, named by `aria-describedby`. */
  help?: React.ReactNode;
  /** Classes of the label text (`font-normal` in a list of options). */
  labelClassName?: string | undefined;
  /** Layout classes of the row (alignment, margin, width), never colors or size. */
  rowClassName?: string | undefined;
}

/**
 * One option of a radio group (the group is a `FormField as="group"`): the
 * radio and its label in one row, the help sentence under it.
 */
export function RadioField({
  id,
  label,
  help,
  labelClassName,
  rowClassName,
  ...radio
}: RadioFieldProps): React.JSX.Element {
  const helpId = help != null ? `${id}-help` : undefined;
  const row = (
    <div className={cn('flex items-center gap-2', rowClassName)}>
      <Radio id={id} aria-describedby={helpId} {...radio} />
      <Label htmlFor={id} className={labelClassName}>
        {label}
      </Label>
    </div>
  );
  if (help == null) return row;
  return (
    <>
      {row}
      <p id={helpId} className="text-xs text-muted-foreground">
        {help}
      </p>
    </>
  );
}
