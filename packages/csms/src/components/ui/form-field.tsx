// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Children, cloneElement, isValidElement, useState } from 'react';
import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { FieldError } from '@/components/ui/field-error';
import { FieldLabelContext, FieldMessageContext } from '@/components/ui/field-message';
import { HelpTip } from '@/components/ui/help-tip';

/** The props `FormField` sets on its control. */
interface ControlProps {
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
}

export interface FormFieldProps {
  /**
   * The control id: the label names it, the help and error ids derive from it.
   * In a group it is the field id (the label is `<id>-label`); a control
   * inside the group with this id is still named by the label.
   */
  id: string;
  label: React.ReactNode;
  /** The help tip beside the label (the info icon of `HelpTip`). */
  tip?: React.ReactNode;
  /** A small control at the right end of the label row, such as a clear button. */
  labelAction?: React.ReactNode;
  /** The help sentence under the control (`text-xs text-muted-foreground`). */
  help?: React.ReactNode;
  /** The field error; any falsy value shows none. */
  error?: React.ReactNode;
  /** Marks the label with a destructive asterisk. */
  required?: boolean | undefined;
  /**
   * How the children are taken; by default one control that `FormField` wires.
   * - `group`: no single control (a radio or checkbox group, an upload, a
   *   segmented control, a read-only value): the row is a `role="group"` named
   *   by the label and described by the help and the error.
   * - `custom`: the control with this `id` sits inside more content (a button
   *   beside it, a note under it, a composite control): the label names it, and
   *   the help and error ids (`<id>-help`, `<id>-error`) are the caller's to name.
   * In both the children stay as they are.
   */
  as?: 'group' | 'custom' | undefined;
  /** `space-y-1` instead of `space-y-2` (dense dialogs and tables). */
  compact?: boolean | undefined;
  /** Layout classes of the row (grid span, width, margin), never colors or size. */
  className?: string | undefined;
  /** Classes of the label text (`sr-only`, `text-xs`). */
  labelClassName?: string | undefined;
  /**
   * One control that takes `invalid` and `aria-describedby` (`Input`,
   * `Select`, `Textarea`, `DecimalInput`, `Combobox`, `PasswordInput`,
   * `DateInput`, `TimeInput`, `DateTimeInput`, `ClearableInput` and the
   * select wrappers), or with `as="group"` any content.
   */
  children: React.ReactNode;
}

function hasValue(node: React.ReactNode): boolean {
  return node != null && node !== false && node !== '';
}

/**
 * A form field row: the label, the control,
 * the help sentence and the field error. It names the help and the error in
 * the control's `aria-describedby` and marks the control `invalid` while an
 * error shows (in a group: the group's `aria-describedby`).
 */
export function FormField({
  id,
  label,
  tip,
  labelAction,
  help,
  error,
  required,
  as,
  compact,
  className,
  labelClassName,
  children,
}: FormFieldProps): React.JSX.Element {
  // What the control says about the typed text (`DecimalInput`), shown in place of the error.
  const [controlMessage, setControlMessage] = useState<string | null>(null);
  const shownError = controlMessage ?? error;
  const helpId = hasValue(help) ? `${id}-help` : undefined;
  const errorId = hasValue(shownError) ? `${id}-error` : undefined;
  const group = as === 'group';
  const custom = as === 'custom';
  const control = group || custom ? null : Children.only(children);
  const field =
    group || custom
      ? children
      : isValidElement<ControlProps>(control)
        ? cloneElement(control, {
            invalid: errorId != null ? true : control.props.invalid,
            'aria-describedby':
              [control.props['aria-describedby'], errorId, helpId].filter(Boolean).join(' ') ||
              undefined,
          })
        : control;
  const groupProps = group
    ? {
        role: 'group',
        'aria-labelledby': `${id}-label`,
        'aria-describedby': [errorId, helpId].filter(Boolean).join(' ') || undefined,
      }
    : {};
  const labelEl = (
    <Label
      id={group ? `${id}-label` : undefined}
      htmlFor={id}
      className={cn('leading-6', labelClassName)}
    >
      {label}
      {required === true && (
        <span className="ml-0.5 text-destructive" aria-hidden="true">
          *
        </span>
      )}
    </Label>
  );
  const labelRow =
    tip != null ? (
      <div className="flex items-center gap-1">
        {labelEl}
        <HelpTip content={tip} />
      </div>
    ) : (
      labelEl
    );
  return (
    <div className={cn(compact === true ? 'space-y-1' : 'space-y-2', className)} {...groupProps}>
      {hasValue(labelAction) ? (
        <div className="flex items-center justify-between gap-2">
          {labelRow}
          {labelAction}
        </div>
      ) : (
        labelRow
      )}
      <FieldLabelContext value={!group && typeof label === 'string' ? label : null}>
        <FieldMessageContext value={group ? null : setControlMessage}>{field}</FieldMessageContext>
      </FieldLabelContext>
      {errorId != null && <FieldError id={errorId}>{shownError}</FieldError>}
      {helpId != null && (
        <p id={helpId} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}
