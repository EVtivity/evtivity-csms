// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Navigate, useParams, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { TaxPriceHint } from '@/components/pricing/TaxPriceHint';
import { TariffRestrictionFields } from '@/components/pricing/TariffRestrictionFields';
import { TariffSaveQuestion, useTariffQuestions } from '@/components/pricing/TariffSaveQuestion';
import { TaxRateInput } from '@/components/ui/tax-rate-input';
import { DEFAULT_TAX_BASIS } from '@evtivity/lib/price-display';
import { useCompanyTaxBasis } from '@/hooks/use-company-tax-basis';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import {
  buildRestrictions,
  EMPTY_RESTRICTION_FIELDS,
  restrictionErrors,
  type RestrictionFields,
  type RestrictionType,
  type TariffRestrictions,
} from '@/lib/tariff-restrictions';
import { useCreatedToast } from '@/components/saved-message';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { TariffScopeFields, type TariffScopeValue } from '@/components/pricing/TariffScopeFields';
import {
  TariffCurrentLimitField,
  tariffCurrentLimitBody,
  tariffCurrentLimitError,
} from '@/components/pricing/TariffCurrentLimitField';
import {
  TariffLoadPriorityField,
  tariffLoadPriorityError,
  tariffLoadPriorityInput,
} from '@/components/pricing/TariffLoadPriorityField';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Tariff {
  id: string;
  pricingGroupId: string;
  name: string;
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  isActive: boolean;
  idleFeePricePerMinute: string | null;
  reservationFeePerMinute: string | null;
  taxRate: string | null;
  restrictions: TariffRestrictions | null;
  priority: number;
  isDefault: boolean;
}

export function TariffCreate(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const canWrite = useHasCompanyWidePermission('pricing:write');
  // Price labels say whether prices are entered excluding or including tax.
  const taxBasis = useCompanyTaxBasis() ?? DEFAULT_TAX_BASIS;

  const [name, setName] = useState('');
  const [pricePerKwh, setPricePerKwh] = useState('');
  const [pricePerMinute, setPricePerMinute] = useState('');
  const [pricePerSession, setPricePerSession] = useState('');
  const [idleFeePricePerMinute, setIdleFeePricePerMinute] = useState('');
  const [reservationFeePerMinute, setReservationFeePerMinute] = useState('');
  const [taxRate, setTaxRate] = useState('');
  const [maxCurrent, setMaxCurrent] = useState('');
  const [loadPriority, setLoadPriority] = useState(tariffLoadPriorityInput(null));
  const [hasSubmitted, setHasSubmitted] = useState(false);

  // Restriction state
  const [restrictionType, setRestrictionType] = useState<RestrictionType>('default');
  const [restrictionFields, setRestrictionFields] =
    useState<RestrictionFields>(EMPTY_RESTRICTION_FIELDS);
  const [scope, setScope] = useState<TariffScopeValue>({ chargingType: 'both', siteIds: null });

  // Site Availability only for a driver or fleet group.
  const { data: group } = useQuery({
    queryKey: ['pricing-groups', id],
    queryFn: () => api.get<{ siteAvailabilityAllowed?: boolean }>(`/v1/pricing-groups/${id ?? ''}`),
    enabled: id != null,
  });
  const siteAvailabilityAllowed = group?.siteAvailabilityAllowed === true;

  const createMutation = useMutation({
    mutationFn: (body: {
      name: string;
      pricePerKwh?: string;
      pricePerMinute?: string;
      pricePerSession?: string;
      idleFeePricePerMinute?: string;
      reservationFeePerMinute?: string;
      taxRate?: string;
      restrictions?: TariffRestrictions | null;
      chargingType?: TariffScopeValue['chargingType'];
      siteIds?: string[];
      maxCurrentA?: number | null;
    }) => api.post<Tariff>(`/v1/pricing-groups/${id ?? ''}/tariffs`, body),
    onSuccess: () => {
      // Every tariff list of the pricing group reads one of these keys.
      void queryClient.invalidateQueries({ queryKey: ['pricing-groups', id ?? ''] });
      void queryClient.invalidateQueries({ queryKey: ['tariffs'] });
      void queryClient.invalidateQueries({ queryKey: ['tariff-schedule', id ?? ''] });
      createdToast();
      void navigate(`/pricing/${id ?? ''}?tab=tariffs`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = t('validation.required');
    const prices = {
      pricePerKwh,
      pricePerMinute,
      pricePerSession,
      idleFeePricePerMinute,
      reservationFeePerMinute,
    };
    for (const [field, value] of Object.entries(prices)) {
      if (value.trim() !== '' && !Number.isFinite(Number(value))) {
        errors[field] = t('validation.invalidNumber');
      }
    }
    // Typed in percent, kept as the fraction the API stores, capped at 1 (100 %).
    if (taxRate.trim() !== '') {
      if (!Number.isFinite(Number(taxRate))) errors.taxRate = t('validation.invalidNumber');
      else if (Number(taxRate) > 1) errors.taxRate = t('validation.max', { max: 100 });
    }
    if (scope.siteIds != null && scope.siteIds.length === 0) {
      errors.siteIds = t('pricing.selectSitesRequired');
    }
    const currentError = scope.chargingType === 'dc' ? null : tariffCurrentLimitError(maxCurrent);
    if (currentError != null) errors.maxCurrentA = t(currentError);
    const priorityError = tariffLoadPriorityError(loadPriority);
    if (priorityError != null) errors.loadPriority = t(priorityError);
    return errors;
  }

  const clientErrors = getValidationErrors();
  const missingRestrictions = restrictionErrors(restrictionType, restrictionFields);
  const askAbout = useTariffQuestions(id ?? '', null);
  const [questions, setQuestions] = useState<string[]>([]);
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    name,
    pricePerKwh,
    pricePerMinute,
    pricePerSession,
    idleFeePricePerMinute,
    reservationFeePerMinute,
    taxRate,
    chargingType: scope.chargingType,
    siteIds: scope.siteIds,
    maxCurrentA: maxCurrent,
    loadPriority,
    restrictions: [restrictionType, restrictionFields],
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0 || Object.keys(missingRestrictions).length > 0) return;
    const open = askAbout(
      {
        pricePerKwh,
        pricePerMinute,
        pricePerSession,
        idleFeePricePerMinute,
        reservationFeePerMinute,
      },
      taxRate,
    );
    if (open.length > 0) setQuestions(open);
    else create();
  }

  function create(): void {
    const body: {
      name: string;
      pricePerKwh?: string;
      pricePerMinute?: string;
      pricePerSession?: string;
      idleFeePricePerMinute?: string;
      reservationFeePerMinute?: string;
      taxRate?: string;
      restrictions?: TariffRestrictions | null;
      chargingType?: TariffScopeValue['chargingType'];
      siteIds?: string[];
      maxCurrentA?: number | null;
      loadPriority: number;
    } = { name, chargingType: scope.chargingType, loadPriority: Number(loadPriority) };
    if (scope.siteIds != null) body.siteIds = scope.siteIds;
    if (pricePerKwh.trim() !== '') body.pricePerKwh = pricePerKwh;
    if (pricePerMinute.trim() !== '') body.pricePerMinute = pricePerMinute;
    if (pricePerSession.trim() !== '') body.pricePerSession = pricePerSession;
    if (idleFeePricePerMinute.trim() !== '') body.idleFeePricePerMinute = idleFeePricePerMinute;
    if (reservationFeePerMinute.trim() !== '')
      body.reservationFeePerMinute = reservationFeePerMinute;
    if (taxRate.trim() !== '') body.taxRate = taxRate;
    const maxCurrentA = tariffCurrentLimitBody(maxCurrent, scope.chargingType);
    if (maxCurrentA != null) body.maxCurrentA = maxCurrentA;
    body.restrictions = buildRestrictions(restrictionType, restrictionFields);
    createMutation.mutate(body);
  }

  // Pricing writes are company-wide: the API answers 404 to a site-restricted user.
  if (!canWrite) return <Navigate to={`/pricing/${id ?? ''}?tab=tariffs`} replace />;

  return (
    <DetailPage backTo={`/pricing/${id ?? ''}?tab=tariffs`} title={t('pricing.createTariff')}>
      <Card>
        <CardContent className="pt-6">
          <form
            onSubmit={handleSubmit}
            noValidate
            className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start"
          >
            <FormField
              id="tariff-name"
              label={t('common.name')}
              error={hasSubmitted && errors.name}
            >
              <Input
                id="tariff-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="tariff-kwh"
              label={t('pricing.pricePerKwh', { context: taxBasis })}
              as="custom"
              error={hasSubmitted && errors.pricePerKwh}
            >
              <DecimalInput
                id="tariff-kwh"
                value={pricePerKwh}
                onChange={setPricePerKwh}
                placeholder="0.25"
                invalid={hasSubmitted && errors.pricePerKwh != null}
              />
              {hasSubmitted && errors.pricePerKwh && <FieldError>{errors.pricePerKwh}</FieldError>}
              <TaxPriceHint price={pricePerKwh} taxRate={taxRate} />
            </FormField>
            <FormField
              id="tariff-min"
              label={t('pricing.pricePerMinute', { context: taxBasis })}
              as="custom"
              error={hasSubmitted && errors.pricePerMinute}
            >
              <DecimalInput
                id="tariff-min"
                value={pricePerMinute}
                onChange={setPricePerMinute}
                placeholder="0.05"
                invalid={hasSubmitted && errors.pricePerMinute != null}
              />
              {hasSubmitted && errors.pricePerMinute && (
                <FieldError>{errors.pricePerMinute}</FieldError>
              )}
              <TaxPriceHint price={pricePerMinute} taxRate={taxRate} />
            </FormField>
            <FormField
              id="tariff-session"
              label={t('pricing.pricePerSession', { context: taxBasis })}
              as="custom"
              error={hasSubmitted && errors.pricePerSession}
            >
              <DecimalInput
                id="tariff-session"
                value={pricePerSession}
                onChange={setPricePerSession}
                placeholder="1.00"
                invalid={hasSubmitted && errors.pricePerSession != null}
              />
              {hasSubmitted && errors.pricePerSession && (
                <FieldError>{errors.pricePerSession}</FieldError>
              )}
              <TaxPriceHint price={pricePerSession} taxRate={taxRate} />
            </FormField>
            <FormField
              id="tariff-idle-fee"
              label={t('pricing.idleFeePricePerMinute', { context: taxBasis })}
              as="custom"
              error={hasSubmitted && errors.idleFeePricePerMinute}
            >
              <DecimalInput
                id="tariff-idle-fee"
                value={idleFeePricePerMinute}
                onChange={setIdleFeePricePerMinute}
                placeholder="0.10"
                invalid={hasSubmitted && errors.idleFeePricePerMinute != null}
              />
              {hasSubmitted && errors.idleFeePricePerMinute && (
                <FieldError>{errors.idleFeePricePerMinute}</FieldError>
              )}
              <TaxPriceHint price={idleFeePricePerMinute} taxRate={taxRate} />
            </FormField>
            <FormField
              id="tariff-reservation-fee"
              label={t('pricing.reservationFeePerMinute', { context: taxBasis })}
              as="custom"
              error={hasSubmitted && errors.reservationFeePerMinute}
            >
              <DecimalInput
                id="tariff-reservation-fee"
                value={reservationFeePerMinute}
                onChange={setReservationFeePerMinute}
                placeholder="0.05"
                invalid={hasSubmitted && errors.reservationFeePerMinute != null}
              />
              {hasSubmitted && errors.reservationFeePerMinute && (
                <FieldError>{errors.reservationFeePerMinute}</FieldError>
              )}
              <p className="text-xs text-muted-foreground">{t('pricing.reservationFeeHelper')}</p>
              <TaxPriceHint price={reservationFeePerMinute} taxRate={taxRate} />
            </FormField>
            <FormField
              id="tariff-tax-rate"
              label={t('pricing.taxRatePercent')}
              help={t('pricing.taxRateHelper')}
              error={hasSubmitted && errors.taxRate}
            >
              <TaxRateInput id="tariff-tax-rate" value={taxRate} onChange={setTaxRate} />
            </FormField>

            <TariffScopeFields
              value={scope}
              onChange={setScope}
              siteAvailabilityAllowed={siteAvailabilityAllowed}
              idPrefix="tariff"
              error={hasSubmitted ? errors.siteIds : undefined}
            />

            <TariffCurrentLimitField
              value={maxCurrent}
              onChange={setMaxCurrent}
              chargingType={scope.chargingType}
              idPrefix="tariff"
              showError={hasSubmitted}
            />

            <TariffLoadPriorityField
              value={loadPriority}
              onChange={setLoadPriority}
              idPrefix="tariff"
              showError={hasSubmitted}
            />

            <TariffRestrictionFields
              idPrefix="tariff"
              type={restrictionType}
              onTypeChange={setRestrictionType}
              fields={restrictionFields}
              onChange={setRestrictionFields}
              appliesToAll={scope.chargingType === 'both' && scope.siteIds == null}
              errors={hasSubmitted ? missingRestrictions : {}}
            />

            {createMutation.isError && <SaveError className="col-span-full" error={saveError} />}

            <div className="col-span-full flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate(`/pricing/${id ?? ''}?tab=tariffs`);
                }}
              />
              <CreateButton
                access="pricing:write"
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
      <TariffSaveQuestion
        questions={questions}
        onClose={() => {
          setQuestions([]);
        }}
        onSave={create}
      />
    </DetailPage>
  );
}
