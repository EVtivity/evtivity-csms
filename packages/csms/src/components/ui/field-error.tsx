// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { getErrorMessage } from '@/lib/error-message';

const ALIGN = { start: '', center: 'text-center', end: 'text-right' } as const;

export interface FieldErrorProps {
  /** The id a control names in `aria-describedby`. */
  id?: string | undefined;
  children: React.ReactNode;
  align?: keyof typeof ALIGN | undefined;
  /** Layout classes only (margin, padding), never color or size. */
  className?: string | undefined;
  'data-testid'?: string | undefined;
}

/**
 * The error line under a field:
 * `text-sm text-destructive`, no live role (a submit can raise many at once;
 * the control carries `aria-invalid` and names this line by its `id`).
 */
export function FieldError({
  id,
  children,
  align = 'start',
  className,
  'data-testid': testId,
}: FieldErrorProps): React.JSX.Element {
  return (
    <p
      id={id}
      data-slot="field-error"
      data-testid={testId}
      className={cn('text-sm text-destructive', ALIGN[align], className)}
    >
      {children}
    </p>
  );
}

export interface FieldHintProps {
  id?: string | undefined;
  /** The value breaks the rule the hint states: the hint shows in the error color. */
  invalid?: boolean | undefined;
  children: React.ReactNode;
  /** Layout classes only (margin, padding), never color or size. */
  className?: string | undefined;
  'data-testid'?: string | undefined;
}

/** A help line under a field that turns to the error color while the value breaks it. */
export function FieldHint({
  id,
  invalid,
  children,
  className,
  'data-testid': testId,
}: FieldHintProps): React.JSX.Element {
  return (
    <p
      id={id}
      data-testid={testId}
      className={cn(
        'text-xs',
        invalid === true ? 'text-destructive' : 'text-muted-foreground',
        className,
      )}
    >
      {children}
    </p>
  );
}

export interface SaveErrorProps {
  /** A failed request: the line shows `getErrorMessage(error, t)`. Ignored when children are given. */
  error?: unknown;
  /** The message itself, when it is not a request error. */
  children?: React.ReactNode;
  id?: string | undefined;
  align?: keyof typeof ALIGN | undefined;
  /** Layout classes only (margin, padding), never color or size. */
  className?: string | undefined;
  'data-testid'?: string | undefined;
}

/**
 * The form-level error of a save, submit or action: `text-sm text-destructive` with `role="alert"`. Renders nothing
 * without children and without an error. The error of an earlier save goes when the next
 * submit of its form starts, also when the form's own checks stop that submit.
 */
export function SaveError({
  error,
  children,
  id,
  align = 'start',
  className,
  'data-testid': testId,
}: SaveErrorProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const line = useRef<HTMLParagraphElement>(null);
  const [answered, setAnswered] = useState<unknown>(null);
  const shown = error === answered ? null : error;
  useEffect(() => {
    const form = shown == null ? null : line.current?.closest('form');
    if (form == null) return;
    const submitted = (): void => {
      setAnswered(shown);
    };
    form.addEventListener('submit', submitted, true);
    return () => {
      form.removeEventListener('submit', submitted, true);
    };
  }, [shown]);
  const message = children ?? (shown == null ? null : getErrorMessage(shown, t));
  if (message == null || message === false || message === '') return null;
  return (
    <p
      ref={line}
      id={id}
      role="alert"
      data-slot="save-error"
      data-testid={testId}
      className={cn('text-sm text-destructive', ALIGN[align], className)}
    >
      {message}
    </p>
  );
}
