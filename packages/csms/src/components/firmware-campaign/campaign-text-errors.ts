// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import {
  FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH,
  FIRMWARE_URL_MAX_LENGTH,
  FIRMWARE_VERSION_MAX_LENGTH,
  isFirmwareUrl,
} from '@evtivity/lib/firmware-campaign';

/** What the API refuses in the name, firmware URL and version of a campaign, by request field. */
export function getCampaignTextErrors(
  values: { name: string; firmwareUrl: string; version: string },
  t: TFunction,
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (values.name.trim() === '') {
    errors['name'] = t('validation.required');
  } else if (values.name.length > FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH) {
    errors['name'] = t('validation.maxLength', { max: FIRMWARE_CAMPAIGN_NAME_MAX_LENGTH });
  }
  if (values.firmwareUrl.trim() === '') {
    errors['firmwareUrl'] = t('validation.required');
  } else if (values.firmwareUrl.length > FIRMWARE_URL_MAX_LENGTH) {
    errors['firmwareUrl'] = t('validation.maxLength', { max: FIRMWARE_URL_MAX_LENGTH });
  } else if (!isFirmwareUrl(values.firmwareUrl)) {
    errors['firmwareUrl'] = t('validation.firmwareUrl');
  }
  if (values.version.length > FIRMWARE_VERSION_MAX_LENGTH) {
    errors['version'] = t('validation.maxLength', { max: FIRMWARE_VERSION_MAX_LENGTH });
  }
  return errors;
}
