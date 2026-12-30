// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ParseKeys, TFunction } from 'i18next';
import { ApiError, getApiErrorCode } from './api';
import { getErrorMessage } from './error-message';

/** No clear answer: the API may have saved the request. A 4xx is a refusal, nothing was saved. */
export function isAnswerLost(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status < 400 || error.status >= 500;
}

/** The request id saved an earlier try with other values: that try is recorded. */
export function isFirstTrySaved(error: unknown): boolean {
  return getApiErrorCode(error) === 'PAYMENT_REQUEST_ID_REUSED';
}

/**
 * The error of an import. A lost answer never says that the import failed: the rows may be stored.
 * The list of the page reads again then, and the same file again adds nothing twice.
 */
export function importErrorMessage(error: unknown, t: TFunction, fallbackKey?: ParseKeys): string {
  return isAnswerLost(error) ? t('common.importUnknown') : getErrorMessage(error, t, fallbackKey);
}
