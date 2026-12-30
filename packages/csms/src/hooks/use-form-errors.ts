// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ApiError, getApiErrorFieldDetails } from '@/lib/api';
import { getErrorMessage, serverFieldMessage } from '@/lib/error-message';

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

/** An error code to the field it belongs to and the text it shows there. */
type OwnTexts = Partial<Record<string, [field: string, message: string]>>;

function errorCode(error: unknown): string | null {
  if (error == null) return null;
  const body = error instanceof ApiError ? error.body : null;
  const code = body != null && typeof body === 'object' ? (body as { code?: unknown }).code : null;
  return typeof code === 'string' ? code : null;
}

/**
 * The refused fields of a failed save with the reason in the language of the page. A
 * refusal with a code of its own and the `field` it is about gives the text of that code;
 * its `details` are the values of the text, not fields.
 */
function refusedFields(error: unknown, t: TFunction): Array<[string, string]> {
  if (error == null) return [];
  const body = error instanceof ApiError ? error.body : null;
  if (body != null && typeof body === 'object') {
    const { code, field } = body as { code?: unknown; field?: unknown };
    if (typeof field === 'string' && typeof code === 'string' && code !== 'VALIDATION_ERROR') {
      return [[field, getErrorMessage(error, t)]];
    }
  }
  return Object.entries(getApiErrorFieldDetails(error)).map(([path, message]) => [
    path,
    serverFieldMessage(message, t),
  ]);
}

/**
 * The errors of a create or edit form. A refusal by the server belongs to the
 * value it was given for: it shows at its field until that value changes, and
 * it never blocks a submit. Only the form's own checks (`clientErrors`) may do
 * that, so a corrected form can always be sent again.
 *
 * @param clientErrors the form's own checks on the current values
 * @param values the current value of each field, by its name in the request body
 * @param ownTexts codes the form explains itself: the field and the text, in place of the text of
 * the code, so nothing else stands beside the buttons
 */
export function useFormErrors(
  mutation: FormMutation,
  clientErrors: Record<string, string>,
  values: Record<string, unknown>,
  ownTexts: OwnTexts = {},
): FormErrors {
  const { t } = useTranslation();
  // The values of the last submit, read in the render the submit causes.
  const [submitted, setSubmitted] = useState({ at: mutation.submittedAt, values });
  if (submitted.at !== mutation.submittedAt) {
    setSubmitted({ at: mutation.submittedAt, values });
  }

  const own = ownTexts[errorCode(mutation.error) ?? ''];
  const refused = own != null ? [own] : refusedFields(mutation.error, t);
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
    serverErrors[field] ??= message;
  }
  return {
    errors: { ...serverErrors, ...clientErrors },
    saveError: own != null || (refused.length > 0 && current.length === 0) ? null : mutation.error,
  };
}

function sameValue(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}
