// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
import { DEFAULT_TAX_BASIS } from '@evtivity/lib/price-display';
import { useCompanyTaxBasis } from '@/hooks/use-company-tax-basis';
import { Input } from '@/components/ui/input';
import { TimeInput } from '@/components/ui/time-input';
import { Select } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { api, ApiError, getApiErrorFieldDetails } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import {
  buildRestrictions,
  isRestrictionType,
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
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { CheckboxField } from '@/components/ui/checkbox-field';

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
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [selectedDays, setSelectedDays] = useState<number[]>([]);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [thresholdKwh, setThresholdKwh] = useState('');
  const [scope, setScope] = useState<TariffScopeValue>({ chargingType: 'both', siteIds: null });

  // Site Availability only for a driver or fleet group (owner decision D-B).
  const { data: group } = useQuery({
    queryKey: ['pricing-groups', id],
    queryFn: () => api.get<{ siteAvailabilityAllowed?: boolean }>(`/v1/pricing-groups/${id ?? ''}`),
    enabled: id != null,
  });
  const siteAvailabilityAllowed = group?.siteAvailabilityAllowed === true;

  const dayLabels = [
    t('pricing.sunday'),
    t('pricing.monday'),
    t('pricing.tuesday'),
    t('pricing.wednesday'),
    t('pricing.thursday'),
    t('pricing.friday'),
    t('pricing.saturday'),
  ];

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
      void queryClient.invalidateQueries({ queryKey: ['pricing-groups', id ?? ''] });
      createdToast();
      void navigate(`/pricing/${id ?? ''}?tab=tariffs`);
    },
  });

  function toggleDay(day: number): void {
    setSelectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  }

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
    // Tax rate is a decimal fraction (0.19 = 19%), capped at 1 by the API.
    if (taxRate.trim() !== '') {
      if (!Number.isFinite(Number(taxRate))) errors.taxRate = t('validation.invalidNumber');
      else if (Number(taxRate) > 1) errors.taxRate = t('validation.max', { max: 1 });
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

  const errors = { ...getValidationErrors(), ...getApiErrorFieldDetails(createMutation.error) };

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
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
    body.restrictions = buildRestrictions(restrictionType, {
      startTime,
      endTime,
      allDay,
      days: selectedDays,
      startDate,
      endDate,
      thresholdKwh,
    });
    createMutation.mutate(body);
  }

  const conflictMessage =
    createMutation.error instanceof ApiError && createMutation.error.status === 409
      ? getErrorMessage(createMutation.error, t)
      : null;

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
              label={t('pricing.taxRate')}
              help={t('pricing.taxRateHelper')}
              error={hasSubmitted && errors.taxRate}
            >
              <DecimalInput
                id="tariff-tax-rate"
                value={taxRate}
                onChange={setTaxRate}
                placeholder="0.08"
              />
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

            <div className="col-span-full border-t pt-4 space-y-4">
              <p className="text-sm font-medium">{t('pricing.restrictions')}</p>
              <FormField
                id="tariff-restriction-type"
                label={t('pricing.tariffType')}
                help={t('pricing.defaultTariffHelper')}
              >
                <Select
                  id="tariff-restriction-type"
                  value={restrictionType}
                  onChange={(e) => {
                    if (isRestrictionType(e.target.value)) setRestrictionType(e.target.value);
                  }}
                >
                  <option value="default">
                    {scope.chargingType === 'both' && scope.siteIds == null
                      ? t('pricing.noRestrictions')
                      : t('pricing.noRestrictionsPlain')}
                  </option>
                  <option value="time">{t('pricing.timeRange')}</option>
                  <option value="dayTime">{t('pricing.dayOfWeek')}</option>
                  <option value="seasonal">{t('pricing.dateRange')}</option>
                  <option value="holiday">{t('pricing.holiday')}</option>
                  <option value="energy">{t('pricing.energyThreshold')}</option>
                </Select>
              </FormField>

              {restrictionType === 'dayTime' && (
                <CheckboxField
                  id="tariff-all-day"
                  label={t('pricing.allDay')}
                  labelClassName="font-normal leading-5 cursor-pointer"
                  rowClassName="gap-1.5"
                  checked={allDay}
                  onChange={() => {
                    setAllDay((prev) => !prev);
                  }}
                />
              )}

              {(restrictionType === 'time' || (restrictionType === 'dayTime' && !allDay)) && (
                <div className="grid grid-cols-2 gap-4 items-start">
                  <FormField id="tariff-start-time" label={t('pricing.startTime')}>
                    <TimeInput
                      id="tariff-start-time"
                      value={startTime}
                      onChange={(value) => {
                        setStartTime(value);
                      }}
                    />
                  </FormField>
                  <FormField id="tariff-end-time" label={t('pricing.endTime')}>
                    <TimeInput
                      id="tariff-end-time"
                      value={endTime}
                      onChange={(value) => {
                        setEndTime(value);
                      }}
                    />
                  </FormField>
                  <p className="col-span-full text-xs text-muted-foreground">
                    {t('pricing.timeRangeHelper')}
                  </p>
                </div>
              )}

              {restrictionType === 'dayTime' && (
                <FormField
                  id="field-pricing-day-of-week"
                  label={t('pricing.dayOfWeek')}
                  as="group"
                  help={t('pricing.dayWindowHint')}
                >
                  <div className="flex flex-wrap items-start gap-3">
                    {dayLabels.map((label, idx) => (
                      <CheckboxField
                        key={idx}
                        id={`tariff-day-${String(idx)}`}
                        label={label}
                        labelClassName="font-normal leading-5 cursor-pointer"
                        rowClassName="gap-1.5"
                        checked={selectedDays.includes(idx)}
                        onChange={() => {
                          toggleDay(idx);
                        }}
                      />
                    ))}
                  </div>
                </FormField>
              )}

              {restrictionType === 'seasonal' && (
                <div className="grid grid-cols-2 gap-4 items-start">
                  <FormField id="tariff-start-date" label={t('pricing.startDate')}>
                    <Input
                      id="tariff-start-date"
                      value={startDate}
                      onChange={(e) => {
                        setStartDate(e.target.value);
                      }}
                      placeholder="MM-DD"
                    />
                  </FormField>
                  <FormField id="tariff-end-date" label={t('pricing.endDate')}>
                    <Input
                      id="tariff-end-date"
                      value={endDate}
                      onChange={(e) => {
                        setEndDate(e.target.value);
                      }}
                      placeholder="MM-DD"
                    />
                  </FormField>
                  <p className="col-span-full text-xs text-muted-foreground">
                    {t('pricing.dateRangeHelper')}
                  </p>
                </div>
              )}

              {restrictionType === 'holiday' && (
                <p className="text-sm text-muted-foreground">{t('pricing.holidayDescription')}</p>
              )}

              {restrictionType === 'energy' && (
                <FormField id="tariff-threshold" label={t('pricing.thresholdKwh')}>
                  <DecimalInput
                    id="tariff-threshold"
                    value={thresholdKwh}
                    onChange={setThresholdKwh}
                    placeholder="50"
                  />
                </FormField>
              )}
            </div>

            {conflictMessage != null && (
              <div className="col-span-full">
                <FieldError>{conflictMessage}</FieldError>
              </div>
            )}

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
    </DetailPage>
  );
}
