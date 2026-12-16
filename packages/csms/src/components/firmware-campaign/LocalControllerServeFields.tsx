// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { isFirmwareChecksum } from '@evtivity/lib/local-controller-update';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';

/** Serve From Local Controller and the MD5 the controllers check, as typed. */
export interface LocalControllerServeValue {
  serve: boolean;
  checksum: string;
}

export interface LocalControllerServeErrors {
  firmwareChecksum?: string;
}

export const EMPTY_LOCAL_CONTROLLER_SERVE: LocalControllerServeValue = {
  serve: false,
  checksum: '',
};

export function getLocalControllerServeErrors(
  value: LocalControllerServeValue,
  t: TFunction,
): LocalControllerServeErrors {
  if (!value.serve) return {};
  const checksum = value.checksum.trim();
  if (checksum === '') return { firmwareChecksum: t('validation.required') };
  if (!isFirmwareChecksum(checksum)) {
    return { firmwareChecksum: t('firmwareCampaigns.invalidChecksum') };
  }
  return {};
}

/** The fields to send; the checksum only while serving from controllers. */
export function localControllerServePayload(value: LocalControllerServeValue): {
  serveFromLocalController: boolean;
  firmwareChecksum?: string;
} {
  const checksum = value.checksum.trim();
  return value.serve
    ? { serveFromLocalController: true, firmwareChecksum: checksum }
    : { serveFromLocalController: false };
}

export function localControllerServeValue(campaign: {
  serveFromLocalController?: boolean;
  firmwareChecksum?: string | null;
}): LocalControllerServeValue {
  return {
    serve: campaign.serveFromLocalController === true,
    checksum: campaign.firmwareChecksum ?? '',
  };
}

interface Props {
  value: LocalControllerServeValue;
  onChange: (value: LocalControllerServeValue) => void;
  idPrefix: string;
  errors?: LocalControllerServeErrors;
}

/** The Serve From Local Controller option of a firmware campaign. */
export function LocalControllerServeFields({
  value,
  onChange,
  idPrefix,
  errors = {},
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <CheckboxField
        id={`${idPrefix}-serve-from-local-controller`}
        label={t('firmwareCampaigns.serveFromLocalController')}
        help={t('firmwareCampaigns.serveFromLocalControllerHelp')}
        checked={value.serve}
        onChange={(e) => {
          onChange({ ...value, serve: e.target.checked });
        }}
      />
      {value.serve && (
        <FormField
          id={`${idPrefix}-firmware-checksum`}
          label={t('firmwareCampaigns.firmwareChecksum')}
          help={t('firmwareCampaigns.firmwareChecksumHelp')}
          error={errors.firmwareChecksum}
        >
          <Input
            id={`${idPrefix}-firmware-checksum`}
            value={value.checksum}
            maxLength={32}
            spellCheck={false}
            onChange={(e) => {
              onChange({ ...value, checksum: e.target.value });
            }}
            invalid={errors.firmwareChecksum != null}
          />
        </FormField>
      )}
    </div>
  );
}
