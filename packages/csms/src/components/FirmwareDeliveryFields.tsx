// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  FIRMWARE_RETRIES_MAX,
  FIRMWARE_RETRY_INTERVAL_MAX_SECONDS,
} from '@evtivity/lib/firmware-campaign';
import { Input } from '@/components/ui/input';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { fromZonedInput, toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { FormField } from '@/components/ui/form-field';

/**
 * Download retries, retry interval and install time of a firmware campaign, as
 * typed. Empty leaves the value to the station.
 */
export interface FirmwareDeliveryValue {
  retries: string;
  retryInterval: string;
  /** datetime-local value in the browser's time zone. */
  installDateTime: string;
}

export interface FirmwareDeliveryErrors {
  retries?: string;
  retryInterval?: string;
  installDateTime?: string;
}

export const EMPTY_FIRMWARE_DELIVERY: FirmwareDeliveryValue = {
  retries: '',
  retryInterval: '',
  installDateTime: '',
};

function wholeNumberIn(text: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(text)) return false;
  const n = Number(text);
  return n >= min && n <= max;
}

/** Field errors; empty when every field is empty or valid. */
export function getFirmwareDeliveryErrors(
  value: FirmwareDeliveryValue,
  t: TFunction,
  timezone: string,
  now: Date = new Date(),
): FirmwareDeliveryErrors {
  const errors: FirmwareDeliveryErrors = {};
  const retries = value.retries.trim();
  if (retries !== '' && !wholeNumberIn(retries, 0, FIRMWARE_RETRIES_MAX)) {
    errors.retries = t('firmwareCampaigns.invalidRetries', { max: FIRMWARE_RETRIES_MAX });
  }
  const interval = value.retryInterval.trim();
  if (interval !== '' && !wholeNumberIn(interval, 1, FIRMWARE_RETRY_INTERVAL_MAX_SECONDS)) {
    errors.retryInterval = t('firmwareCampaigns.invalidRetryInterval', {
      max: FIRMWARE_RETRY_INTERVAL_MAX_SECONDS,
    });
  }
  const install = value.installDateTime.trim();
  if (install !== '') {
    const at = fromZonedInput(install, timezone);
    if (!Number.isFinite(at.getTime()) || at.getTime() <= now.getTime()) {
      errors.installDateTime = t('firmwareCampaigns.installInPast');
    }
  }
  return errors;
}

/**
 * The fields to send. `clearEmpty` sends null for an empty field (an edit that
 * removes a value); otherwise an empty field is left out. `originalInstall` is
 * the stored install time an edit started from.
 */
export function firmwareDeliveryPayload(
  value: FirmwareDeliveryValue,
  clearEmpty: boolean,
  timezone: string,
  originalInstall?: string | null,
): {
  retries?: number | null;
  retryInterval?: number | null;
  installDateTime?: string | null;
} {
  const retries = value.retries.trim();
  const interval = value.retryInterval.trim();
  const install = value.installDateTime.trim();
  const empty = clearEmpty ? null : undefined;
  const payload: {
    retries?: number | null;
    retryInterval?: number | null;
    installDateTime?: string | null;
  } = {};
  const r = retries !== '' ? Number(retries) : empty;
  const i = interval !== '' ? Number(interval) : empty;
  const d = install !== '' ? zonedInputToIso(install, timezone, originalInstall) : empty;
  if (r !== undefined) payload.retries = r;
  if (i !== undefined) payload.retryInterval = i;
  if (d !== undefined) payload.installDateTime = d;
  return payload;
}

/** The form value of a stored campaign. */
export function firmwareDeliveryValue(
  campaign: {
    retries: number | null;
    retryInterval: number | null;
    installDateTime: string | null;
  },
  timezone: string,
): FirmwareDeliveryValue {
  return {
    retries: campaign.retries != null ? String(campaign.retries) : '',
    retryInterval: campaign.retryInterval != null ? String(campaign.retryInterval) : '',
    installDateTime: toZonedInput(campaign.installDateTime, timezone),
  };
}

interface Props {
  value: FirmwareDeliveryValue;
  onChange: (value: FirmwareDeliveryValue) => void;
  idPrefix: string;
  errors?: FirmwareDeliveryErrors;
}

export function FirmwareDeliveryFields({
  value,
  onChange,
  idPrefix,
  errors = {},
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
      <FormField
        id={`${idPrefix}-retries`}
        label={t('firmwareCampaigns.retries')}
        help={t('firmwareCampaigns.retriesHelp')}
        error={errors.retries != null ? errors.retries : undefined}
      >
        <Input
          id={`${idPrefix}-retries`}
          type="number"
          inputMode="numeric"
          min={0}
          max={FIRMWARE_RETRIES_MAX}
          step={1}
          value={value.retries}
          onChange={(e) => {
            onChange({ ...value, retries: e.target.value });
          }}
        />
      </FormField>
      <FormField
        id={`${idPrefix}-retry-interval`}
        label={t('firmwareCampaigns.retryInterval')}
        help={t('firmwareCampaigns.retryIntervalHelp')}
        error={errors.retryInterval != null ? errors.retryInterval : undefined}
      >
        <Input
          id={`${idPrefix}-retry-interval`}
          type="number"
          inputMode="numeric"
          min={1}
          max={FIRMWARE_RETRY_INTERVAL_MAX_SECONDS}
          step={1}
          value={value.retryInterval}
          onChange={(e) => {
            onChange({ ...value, retryInterval: e.target.value });
          }}
        />
      </FormField>
      <FormField
        id={`${idPrefix}-install-date-time`}
        label={t('firmwareCampaigns.installDateTime')}
        help={t('firmwareCampaigns.installDateTimeHelp')}
        error={errors.installDateTime != null ? errors.installDateTime : undefined}
      >
        <DateTimeInput
          id={`${idPrefix}-install-date-time`}
          value={value.installDateTime}
          onChange={(next) => {
            onChange({ ...value, installDateTime: next });
          }}
          invalid={errors.installDateTime != null}
        />
      </FormField>
    </div>
  );
}
