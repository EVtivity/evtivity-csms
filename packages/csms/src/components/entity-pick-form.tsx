// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Label } from '@/components/ui/label';
import { FieldError } from '@/components/ui/field-error';

interface EntityPickFormProps {
  /** The field id, given to the combobox so the label names it. */
  id: string;
  label: string;
  /** True once a record is picked. */
  picked: boolean;
  /** Runs on submit with a pick. A submit without one shows "Select an option". */
  onSubmit: () => void;
  /** The submit button beside the field (`CreateButton type="submit"`, an Assign button). */
  action: React.ReactNode;
  /** The error of the last request, under the field. */
  error?: React.ReactNode;
  /**
   * The combobox, given its field id, whether to draw the error border and the
   * ids of the error lines it names in `aria-describedby`.
   */
  children: (field: {
    id: string;
    invalid: boolean;
    'aria-describedby': string | undefined;
  }) => React.ReactNode;
}

/**
 * Pick one record with a search combobox and act on it with the button beside
 * it (add a driver to a fleet, assign a pricing group). Replaces an always-open
 * list of result buttons under a search field.
 */
export function EntityPickForm({
  id,
  label,
  picked,
  onSubmit,
  action,
  error,
  children,
}: EntityPickFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const missing = hasSubmitted && !picked;
  const errorId = `${id}-error`;
  const requestErrorId = `${id}-request-error`;
  const hasRequestError = error != null && error !== false;
  const describedBy =
    [missing ? errorId : null, hasRequestError ? requestErrorId : null].filter(Boolean).join(' ') ||
    undefined;
  return (
    <form
      noValidate
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        setHasSubmitted(true);
        if (picked) onSubmit();
      }}
    >
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          {children({ id, invalid: missing, 'aria-describedby': describedBy })}
        </div>
        {action}
      </div>
      {missing && <FieldError id={errorId}>{t('validation.selectRequired')}</FieldError>}
      {hasRequestError && <FieldError id={requestErrorId}>{error}</FieldError>}
    </form>
  );
}
