// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Why the server does not keep the picture of a floor plan, in plain words.

import type { TFunction } from 'i18next';
import { ApiError, getApiErrorCode } from '@/lib/api';
import { GATEWAY_STATUSES, getErrorMessage } from '@/lib/error-message';
import { formatNumber } from '@/lib/formatting';
import { FloorPlanUploadError } from './design-api';
import { MAX_PLAN_PICTURE_BYTES } from './plan-file';

/** The most pictures a site keeps, when that is why one was refused. */
function capOf(err: unknown): number | null {
  const body = (err as { body?: { field?: unknown; details?: { cap?: unknown } } } | null)?.body;
  const cap = body?.details?.cap;
  return body?.field === 'floorPlans' && typeof cap === 'number' ? cap : null;
}

export function pictureTooLargeText(t: TFunction): string {
  return t('layoutDesigner.notice.planPictureTooLarge', {
    mb: formatNumber(MAX_PLAN_PICTURE_BYTES / 1024 / 1024, 0),
  });
}

/** Why a chosen picture was refused. */
export function planRefusalText(err: unknown, t: TFunction): string {
  const cap = capOf(err);
  if (cap != null) return t('layoutDesigner.notice.planCap', { cap });
  switch (getApiErrorCode(err)) {
    case 'STORAGE_NOT_CONFIGURED':
      return t('layoutDesigner.notice.planNoStorage');
    case 'VALIDATION_ERROR':
      return t('layoutDesigner.notice.planRefused');
    default:
      return getErrorMessage(err, t);
  }
}

/**
 * Whether the server or the storage answered an upload with a refusal. False when it ended
 * without an answer: the connection was lost or the page was left, which says nothing about
 * the picture.
 */
export function planWasRefused(err: unknown): boolean {
  if (err instanceof FloorPlanUploadError) return true;
  if (!(err instanceof ApiError) || err.status === 0) return false;
  return getApiErrorCode(err) != null || !GATEWAY_STATUSES.has(err.status);
}

/** What a save says that left the pictures refused with `errors` out. */
export function savedWithoutPlanText(errors: readonly unknown[], t: TFunction): string {
  if (errors.some((err) => getApiErrorCode(err) === 'STORAGE_NOT_CONFIGURED')) {
    return t('layoutDesigner.notice.savedNoStorage');
  }
  const cap = errors.map(capOf).find((c) => c != null);
  return cap != null
    ? t('layoutDesigner.notice.savedPlanCap', {
        reason: t('layoutDesigner.notice.planCap', { cap }),
      })
    : t('layoutDesigner.notice.savedWithoutPlan');
}
