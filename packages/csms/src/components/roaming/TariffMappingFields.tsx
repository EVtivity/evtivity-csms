// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useCanReadSource } from '@/navigation/route-access';
import { PartnerCombobox } from '@/components/partner-combobox';
import { PricingGroupCombobox } from '@/components/pricing-group-combobox';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { ErrorState } from '@/components/ui/content-state';
import { InfoNote } from '@/components/ui/info-note';
import { FormField } from '@/components/ui/form-field';

export type TariffMappingSource = 'tariff' | 'pricingGroup';

/** The fields of a tariff mapping form. Empty strings mean "not chosen". */
export interface TariffMappingValues {
  ocpiTariffId: string;
  /** '' publishes to every partner. */
  partnerId: string;
  source: TariffMappingSource;
  tariffId: string;
  pricingGroupId: string;
}

export interface TariffMappingRecord {
  ocpiTariffId: string;
  partnerId: string | null;
  tariffId: string | null;
  pricingGroupId: string | null;
}

export interface TariffMappingBody {
  ocpiTariffId: string;
  partnerId: string | null;
  tariffId: string | null;
  pricingGroupId: string | null;
}

export const EMPTY_TARIFF_MAPPING: TariffMappingValues = {
  ocpiTariffId: '',
  partnerId: '',
  source: 'pricingGroup',
  tariffId: '',
  pricingGroupId: '',
};

export function tariffMappingValues(mapping: TariffMappingRecord): TariffMappingValues {
  return {
    ocpiTariffId: mapping.ocpiTariffId,
    partnerId: mapping.partnerId ?? '',
    source: mapping.tariffId != null ? 'tariff' : 'pricingGroup',
    tariffId: mapping.tariffId ?? '',
    pricingGroupId: mapping.pricingGroupId ?? '',
  };
}

/** The request body: exactly one of tariffId and pricingGroupId. */
export function tariffMappingBody(values: TariffMappingValues): TariffMappingBody {
  return {
    ocpiTariffId: values.ocpiTariffId.trim(),
    partnerId: values.partnerId === '' ? null : values.partnerId,
    tariffId: values.source === 'tariff' ? values.tariffId : null,
    pricingGroupId: values.source === 'pricingGroup' ? values.pricingGroupId : null,
  };
}

/** The values by the field names a refusal of the API uses (`source`: the tariff or group). */
export function tariffMappingFormValues(values: TariffMappingValues): Record<string, unknown> {
  const body = tariffMappingBody(values);
  return {
    ocpiTariffId: body.ocpiTariffId,
    partnerId: body.partnerId,
    source: [body.tariffId, body.pricingGroupId],
  };
}

/** The characters of an OCPI tariff id, as the API takes them (`lib/ocpi-object-id.ts`). */
const OCPI_ID_CHARACTERS = /^[A-Za-z0-9._~-]+$/;

/** The form's own checks; `useFormErrors` adds what the API refused. */
export function tariffMappingErrors(
  values: TariffMappingValues,
  t: TFunction,
): Record<string, string> {
  const errors: Record<string, string> = {};
  const ocpiTariffId = values.ocpiTariffId.trim();
  if (ocpiTariffId === '') errors.ocpiTariffId = t('validation.required');
  else if (!OCPI_ID_CHARACTERS.test(ocpiTariffId)) {
    errors.ocpiTariffId = t('roaming.tariffs.ocpiTariffIdFormat');
  }
  if (values.source === 'tariff' && values.tariffId === '') {
    errors.source = t('validation.required');
  }
  if (values.source === 'pricingGroup' && values.pricingGroupId === '') {
    errors.source = t('validation.required');
  }
  return errors;
}

interface TariffItem {
  id: string;
  name: string;
  pricingGroupName?: string | null;
}

interface TariffMappingFieldsProps {
  idPrefix: string;
  values: TariffMappingValues;
  onChange: (values: TariffMappingValues) => void;
  /** Errors to show (empty until the form was submitted once). */
  errors: Record<string, string>;
}

/**
 * The fields of a tariff mapping: the OCPI tariff id, the partner, and the
 * internal tariff or pricing group the OCPI tariff is generated from.
 */
export function TariffMappingFields({
  idPrefix,
  values,
  onChange,
  errors,
}: TariffMappingFieldsProps): React.JSX.Element {
  const { t } = useTranslation();

  const canReadPricing = useCanReadSource('/pricing');
  const tariffQuery = useQuery({
    queryKey: ['tariffs-list'],
    queryFn: () => api.get<{ data: TariffItem[]; total: number }>('/v1/pricing/tariffs'),
    staleTime: 60_000,
    enabled: canReadPricing && values.source === 'tariff',
  });
  function set(patch: Partial<TariffMappingValues>): void {
    onChange({ ...values, ...patch });
  }

  return (
    <div className="space-y-4">
      <FormField
        id={`${idPrefix}-ocpi-id`}
        label={t('roaming.tariffs.ocpiTariffId')}
        error={errors.ocpiTariffId}
      >
        <Input
          id={`${idPrefix}-ocpi-id`}
          value={values.ocpiTariffId}
          maxLength={36}
          onChange={(e) => {
            set({ ocpiTariffId: e.target.value });
          }}
          placeholder="TARIFF-001"
          invalid={errors.ocpiTariffId != null}
        />
      </FormField>

      <FormField
        id={`${idPrefix}-partner`}
        label={t('roaming.tariffs.partner')}
        help={t('roaming.tariffs.partnerHint')}
      >
        <PartnerCombobox
          id={`${idPrefix}-partner`}
          value={values.partnerId}
          placeholder={t('roaming.tariffs.allPartners')}
          onChange={(id) => {
            set({ partnerId: id });
          }}
        />
      </FormField>

      <FormField
        id={`${idPrefix}-source`}
        label={t('roaming.tariffs.publishedFrom')}
        help={
          values.source === 'pricingGroup'
            ? t('roaming.tariffs.sourcePricingGroupHint')
            : t('roaming.tariffs.sourceTariffHint')
        }
      >
        <Select
          id={`${idPrefix}-source`}
          value={values.source}
          onChange={(e) => {
            set({ source: e.target.value as TariffMappingSource });
          }}
        >
          <option value="pricingGroup">{t('roaming.tariffs.sourcePricingGroup')}</option>
          <option value="tariff">{t('roaming.tariffs.sourceTariff')}</option>
        </Select>
      </FormField>

      {!canReadPricing ? (
        <InfoNote tone="warning">{t('roaming.tariffs.noPricingAccess')}</InfoNote>
      ) : values.source === 'pricingGroup' ? (
        <FormField
          id={`${idPrefix}-group`}
          label={t('roaming.tariffs.pricingGroup')}
          error={errors.source}
        >
          <PricingGroupCombobox
            id={`${idPrefix}-group`}
            value={values.pricingGroupId}
            placeholder={t('roaming.tariffs.selectPricingGroup')}
            invalid={errors.source != null && errors.source !== ''}
            onChange={(id) => {
              set({ pricingGroupId: id });
            }}
          />
        </FormField>
      ) : tariffQuery.isLoadingError ? (
        <ErrorState
          message={t('roaming.tariffs.loadFailed')}
          onRetry={() => {
            void tariffQuery.refetch();
          }}
        />
      ) : (
        <FormField
          id={`${idPrefix}-tariff`}
          label={t('roaming.tariffs.internalTariff')}
          error={errors.source}
        >
          <Select
            id={`${idPrefix}-tariff`}
            value={values.tariffId}
            onChange={(e) => {
              set({ tariffId: e.target.value });
            }}
            invalid={errors.source != null}
          >
            <option value="">{t('roaming.tariffs.selectTariff')}</option>
            {(tariffQuery.data?.data ?? []).map((tariff) => (
              <option key={tariff.id} value={tariff.id}>
                {tariff.pricingGroupName != null
                  ? `${tariff.name} (${tariff.pricingGroupName})`
                  : tariff.name}
              </option>
            ))}
          </Select>
        </FormField>
      )}

      <p className="text-xs text-muted-foreground">{t('roaming.tariffs.generatedHint')}</p>
    </div>
  );
}
