// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getApiErrorFieldDetails } from '@/lib/api';
import { serverFieldMessage } from '@/lib/error-message';

/** The part of a mutation the hook reads (`useMutation`). */
interface FormMutation {
  error: unknown;
  /** Changes with every submit. */
  submittedAt: number;
}

export interface FormErrors {
  /** The message per field: the form's own check, else the server's refusal. */
  errors: Record<string, string>;
  /**
   * The failed save for `SaveError`, null once every field the server refused
   * was changed.
   */
  saveError: unknown;
}

/**
 * The errors of a create or edit form. A refusal by the server belongs to the
 * value it was given for: it shows at its field until that value changes, and
 * it never blocks a submit. Only the form's own checks (`clientErrors`) may do
 * that, so a corrected form can always be sent again.
 *
 * @param clientErrors the form's own checks on the current values
 * @param values the current value of each field, by its name in the request body
 */
export function useFormErrors(
  mutation: FormMutation,
  clientErrors: Record<string, string>,
  values: Record<string, unknown>,
): FormErrors {
  const { t } = useTranslation();
  // The values of the last submit, read in the render the submit causes.
  const [submitted, setSubmitted] = useState({ at: mutation.submittedAt, values });
  if (submitted.at !== mutation.submittedAt) {
    setSubmitted({ at: mutation.submittedAt, values });
  }

  const refused = Object.entries(getApiErrorFieldDetails(mutation.error));
  const unchanged = (path: string): boolean => {
    // `schedulePeriods/0/limit` belongs to the field `schedulePeriods`.
    const [field = path] = path.split('/');
    // A field the form does not name stays until any field changes.
    const names = field in values ? [field] : Object.keys(values);
    return names.every((name) => sameValue(values[name], submitted.values[name]));
  };
  const current = refused.filter(([path]) => unchanged(path));
  const serverErrors: Record<string, string> = {};
  for (const [path, message] of current) {
    const [field = path] = path.split('/');
    serverErrors[field] ??= serverFieldMessage(message, t);
  }
  return {
    errors: { ...serverErrors, ...clientErrors },
    saveError: refused.length > 0 && current.length === 0 ? null : mutation.error,
  };
}

function sameValue(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}
