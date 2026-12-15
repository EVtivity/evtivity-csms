// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  TariffScopeFields,
  TariffSitesSummary,
  useChargingTypeLabel,
  type TariffScopeValue,
} from '@/components/pricing/TariffScopeFields';
import {
  TariffCurrentLimitField,
  TariffCurrentLimitNotEnforced,
  TariffCurrentLimitText,
  tariffCurrentLimitBody,
  tariffCurrentLimitError,
} from '@/components/pricing/TariffCurrentLimitField';
import {
  TariffLoadPriorityField,
  tariffLoadPriorityError,
  tariffLoadPriorityInput,
} from '@/components/pricing/TariffLoadPriorityField';
import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { Trash2 } from 'lucide-react';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CopyableId } from '@/components/copyable-id';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Badge } from '@/components/ui/badge';
import { DecimalInput } from '@/components/ui/decimal-input';
import { TaxPriceHint } from '@/components/pricing/TaxPriceHint';
import { DEFAULT_TAX_BASIS } from '@evtivity/lib/price-display';
import { useCompanyTaxBasis } from '@/hooks/use-company-tax-basis';
import { Input } from '@/components/ui/input';
import { TimeInput } from '@/components/ui/time-input';
import { Select } from '@/components/ui/select';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { api, ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { formatDecimal, formatTaxPercent } from '@/lib/formatting';
import { useSavedToast } from '@/components/saved-message';
import {
  buildRestrictions,
  deriveRestrictionType,
  formatRestrictionSummary,
  isRestrictionType,
  useRestrictionLabels,
  type RestrictionType,
  type TariffRestrictions,
} from '@/lib/tariff-restrictions';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FieldError, SaveError } from '@/components/ui/field-error';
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
  chargingType?: TariffScopeValue['chargingType'];
  siteIds?: string[] | null;
  otherSiteCount?: number;
  maxCurrentA?: number | null;
  loadPriority?: number;
  currentLimitNotEnforcedSiteIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export function TariffDetail(): React.JSX.Element {
  const { id, tariffId } = useParams<{ id: string; tariffId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  // Pricing writes are company-wide: the API answers 404 to a site-restricted user.
  const canWrite = useHasCompanyWidePermission('pricing:write');
  // Price labels say whether prices are entered excluding or including tax.
  const taxBasis = useCompanyTaxBasis() ?? DEFAULT_TAX_BASIS;
  const timezone = useUserTimezone();
  const restrictionLabels = useRestrictionLabels();

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [pricePerKwh, setPricePerKwh] = useState('');
  const [pricePerMinute, setPricePerMinute] = useState('');
  const [pricePerSession, setPricePerSession] = useState('');
  const [idleFeePricePerMinute, setIdleFeePricePerMinute] = useState('');
  const [reservationFeePerMinute, setReservationFeePerMinute] = useState('');
  const [taxRate, setTaxRate] = useState('');
  const [maxCurrent, setMaxCurrent] = useState('');
  const [loadPriority, setLoadPriority] = useState(tariffLoadPriorityInput(null));
  const [isActive, setIsActive] = useState(true);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Restriction edit state
  const [restrictionType, setRestrictionType] = useState<RestrictionType>('default');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [allDay, setAllDay] = useState(false);
  const [selectedDays, setSelectedDays] = useState<number[]>([]);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [thresholdKwh, setThresholdKwh] = useState('');
  const [scope, setScope] = useState<TariffScopeValue>({ chargingType: 'both', siteIds: null });
  const chargingTypeLabel = useChargingTypeLabel();

  // Site Availability only for a driver or fleet group (owner decision D-B).
  const { data: group } = useQuery({
    queryKey: ['pricing-groups', id],
    queryFn: () => api.get<{ siteAvailabilityAllowed?: boolean }>(`/v1/pricing-groups/${id ?? ''}`),
    enabled: id != null,
  });

  const dayLabels = [
    t('pricing.sunday'),
    t('pricing.monday'),
    t('pricing.tuesday'),
    t('pricing.wednesday'),
    t('pricing.thursday'),
    t('pricing.friday'),
    t('pricing.saturday'),
  ];

  const { data: tariff, isLoading } = useQuery({
    queryKey: ['tariffs', id, tariffId],
    queryFn: () => api.get<Tariff>(`/v1/pricing-groups/${id ?? ''}/tariffs/${tariffId ?? ''}`),
    enabled: id != null && tariffId != null,
  });

  const updateMutation = useMutation({
    mutationFn: (body: {
      name?: string;
      pricePerKwh?: string | null;
      pricePerMinute?: string | null;
      pricePerSession?: string | null;
      idleFeePricePerMinute?: string | null;
      reservationFeePerMinute?: string | null;
      taxRate?: string | null;
      isActive?: boolean;
      restrictions?: TariffRestrictions | null;
      chargingType?: TariffScopeValue['chargingType'];
      siteIds?: string[] | null;
      maxCurrentA?: number | null;
      loadPriority?: number;
    }) => api.patch<Tariff>(`/v1/pricing-groups/${id ?? ''}/tariffs/${tariffId ?? ''}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['tariffs'] });
      void queryClient.invalidateQueries({ queryKey: ['tariffs'] });
      setEditing(false);
      setHasSubmitted(false);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () =>
      api.delete<undefined>(`/v1/pricing-groups/${id ?? ''}/tariffs/${tariffId ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tariffs'] });
      void navigate(`/pricing/${id ?? ''}?tab=tariffs`);
    },
  });

  function toggleDay(day: number): void {
    setSelectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  }

  function startEdit(): void {
    if (tariff == null) return;
    setName(tariff.name);
    setPricePerKwh(tariff.pricePerKwh ?? '');
    setPricePerMinute(tariff.pricePerMinute ?? '');
    setPricePerSession(tariff.pricePerSession ?? '');
    setIdleFeePricePerMinute(tariff.idleFeePricePerMinute ?? '');
    setReservationFeePerMinute(tariff.reservationFeePerMinute ?? '');
    setTaxRate(tariff.taxRate ?? '');
    setMaxCurrent(tariff.maxCurrentA != null ? String(tariff.maxCurrentA) : '');
    setLoadPriority(tariffLoadPriorityInput(tariff.loadPriority));
    setIsActive(tariff.isActive);
    setScope({ chargingType: tariff.chargingType ?? 'both', siteIds: tariff.siteIds ?? null });

    const type = deriveRestrictionType(tariff.restrictions);
    setRestrictionType(type);
    if (type === 'time' || type === 'dayTime') {
      setStartTime(tariff.restrictions?.timeRange?.startTime ?? '');
      setEndTime(tariff.restrictions?.timeRange?.endTime ?? '');
    } else {
      setStartTime('');
      setEndTime('');
    }
    if (type === 'dayTime') {
      setSelectedDays(tariff.restrictions?.daysOfWeek ?? []);
      setAllDay(tariff.restrictions?.timeRange == null);
    } else {
      setSelectedDays([]);
      setAllDay(false);
    }
    if (type === 'seasonal') {
      setStartDate(tariff.restrictions?.dateRange?.startDate ?? '');
      setEndDate(tariff.restrictions?.dateRange?.endDate ?? '');
    } else {
      setStartDate('');
      setEndDate('');
    }
    if (type === 'energy') {
      setThresholdKwh(
        tariff.restrictions?.energyThresholdKwh != null
          ? String(tariff.restrictions.energyThresholdKwh)
          : '',
      );
    } else {
      setThresholdKwh('');
    }

    setHasSubmitted(false);
    setEditing(true);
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

  const validationErrors = getValidationErrors();

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(validationErrors).length > 0) return;
    const restrictions = buildRestrictions(restrictionType, {
      startTime,
      endTime,
      allDay,
      days: selectedDays,
      startDate,
      endDate,
      thresholdKwh,
    });
    updateMutation.mutate({
      name,
      pricePerKwh: pricePerKwh.trim() !== '' ? pricePerKwh : null,
      pricePerMinute: pricePerMinute.trim() !== '' ? pricePerMinute : null,
      pricePerSession: pricePerSession.trim() !== '' ? pricePerSession : null,
      idleFeePricePerMinute: idleFeePricePerMinute.trim() !== '' ? idleFeePricePerMinute : null,
      reservationFeePerMinute:
        reservationFeePerMinute.trim() !== '' ? reservationFeePerMinute : null,
      taxRate: taxRate.trim() !== '' ? taxRate : null,
      isActive,
      restrictions,
      // A site-restricted reader sees only part of the sites and cannot save
      // (pricing writes are all-site); the sites are sent only when changed.
      chargingType: scope.chargingType,
      maxCurrentA: tariffCurrentLimitBody(maxCurrent, scope.chargingType),
      loadPriority: Number(loadPriority),
      ...(JSON.stringify(scope.siteIds) !== JSON.stringify(tariff?.siteIds ?? null)
        ? { siteIds: scope.siteIds }
        : {}),
    });
  }

  // Surface the API's specific 409 reason (overlap or in-use) rather than
  // collapsing every conflict into "overlap".
  const conflictMessage =
    updateMutation.error instanceof ApiError && updateMutation.error.status === 409
      ? getErrorMessage(updateMutation.error, t)
      : null;

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (tariff == null) {
    return <FieldError>{t('pricing.tariffDetails')}</FieldError>;
  }

  return (
    <DetailPage
      backTo={`/pricing/${id ?? ''}?tab=tariffs`}
      title={tariff.name}
      subtitle={<CopyableId id={tariff.id} />}
    >
      <TariffCurrentLimitNotEnforced siteIds={tariff.currentLimitNotEnforcedSiteIds} />

      {deleteMutation.error != null && <SaveError error={deleteMutation.error} />}

      <Card>
        <CardHeader
          variant="actions"
          title={t('common.details')}
          actionsClassName="*:grow sm:*:grow-0"
          actions={
            <>
              {canWrite && !editing && (
                <EditButton access={canWrite} label={t('common.edit')} onClick={startEdit} />
              )}
              {canWrite && (
                <RemoveButton
                  access={canWrite}
                  label={t('common.delete')}
                  onClick={() => {
                    setDeleteOpen(true);
                  }}
                />
              )}
            </>
          }
        />
        <CardContent>
          {editing ? (
            <form
              onSubmit={handleSave}
              noValidate
              className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start"
            >
              <FormField
                id="edit-name"
                label={t('common.name')}
                error={hasSubmitted && validationErrors.name}
              >
                <Input
                  id="edit-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                />
              </FormField>
              <FormField id="edit-is-active" label={t('common.status')}>
                <Select
                  id="edit-is-active"
                  value={isActive ? 'true' : 'false'}
                  onChange={(e) => {
                    setIsActive(e.target.value === 'true');
                  }}
                >
                  <option value="true">{t('pricing.active')}</option>
                  <option value="false">{t('pricing.inactive')}</option>
                </Select>
              </FormField>
              <FormField
                id="edit-kwh"
                label={t('pricing.pricePerKwh', { context: taxBasis })}
                as="custom"
              >
                <DecimalInput
                  id="edit-kwh"
                  value={pricePerKwh}
                  onChange={setPricePerKwh}
                  placeholder="0.25"
                  invalid={hasSubmitted && validationErrors.pricePerKwh != null}
                />
                {hasSubmitted && validationErrors.pricePerKwh && (
                  <FieldError>{validationErrors.pricePerKwh}</FieldError>
                )}
                <TaxPriceHint price={pricePerKwh} taxRate={taxRate} />
              </FormField>
              <FormField
                id="edit-min"
                label={t('pricing.pricePerMinute', { context: taxBasis })}
                as="custom"
              >
                <DecimalInput
                  id="edit-min"
                  value={pricePerMinute}
                  onChange={setPricePerMinute}
                  placeholder="0.05"
                  invalid={hasSubmitted && validationErrors.pricePerMinute != null}
                />
                {hasSubmitted && validationErrors.pricePerMinute && (
                  <FieldError>{validationErrors.pricePerMinute}</FieldError>
                )}
                <TaxPriceHint price={pricePerMinute} taxRate={taxRate} />
              </FormField>
              <FormField
                id="edit-session"
                label={t('pricing.pricePerSession', { context: taxBasis })}
                as="custom"
              >
                <DecimalInput
                  id="edit-session"
                  value={pricePerSession}
                  onChange={setPricePerSession}
                  placeholder="1.00"
                  invalid={hasSubmitted && validationErrors.pricePerSession != null}
                />
                {hasSubmitted && validationErrors.pricePerSession && (
                  <FieldError>{validationErrors.pricePerSession}</FieldError>
                )}
                <TaxPriceHint price={pricePerSession} taxRate={taxRate} />
              </FormField>
              <FormField
                id="edit-idle-fee"
                label={t('pricing.idleFeePricePerMinute', { context: taxBasis })}
                as="custom"
              >
                <DecimalInput
                  id="edit-idle-fee"
                  value={idleFeePricePerMinute}
                  onChange={setIdleFeePricePerMinute}
                  placeholder="0.10"
                  invalid={hasSubmitted && validationErrors.idleFeePricePerMinute != null}
                />
                {hasSubmitted && validationErrors.idleFeePricePerMinute && (
                  <FieldError>{validationErrors.idleFeePricePerMinute}</FieldError>
                )}
                <TaxPriceHint price={idleFeePricePerMinute} taxRate={taxRate} />
              </FormField>
              <FormField
                id="edit-reservation-fee"
                label={t('pricing.reservationFeePerMinute', { context: taxBasis })}
                as="custom"
              >
                <DecimalInput
                  id="edit-reservation-fee"
                  value={reservationFeePerMinute}
                  onChange={setReservationFeePerMinute}
                  placeholder="0.05"
                  invalid={hasSubmitted && validationErrors.reservationFeePerMinute != null}
                />
                {hasSubmitted && validationErrors.reservationFeePerMinute && (
                  <FieldError>{validationErrors.reservationFeePerMinute}</FieldError>
                )}
                <p className="text-xs text-muted-foreground">{t('pricing.reservationFeeHelper')}</p>
                <TaxPriceHint price={reservationFeePerMinute} taxRate={taxRate} />
              </FormField>
              <FormField
                id="edit-tax-rate"
                label={t('pricing.taxRate')}
                help={t('pricing.taxRateHelper')}
                error={hasSubmitted && validationErrors.taxRate}
              >
                <DecimalInput
                  id="edit-tax-rate"
                  value={taxRate}
                  onChange={setTaxRate}
                  placeholder="0.08"
                />
              </FormField>

              <TariffScopeFields
                value={scope}
                onChange={setScope}
                siteAvailabilityAllowed={
                  group?.siteAvailabilityAllowed === true || tariff.siteIds != null
                }
                idPrefix="edit"
                error={hasSubmitted ? validationErrors.siteIds : undefined}
              />

              <TariffCurrentLimitField
                value={maxCurrent}
                onChange={setMaxCurrent}
                chargingType={scope.chargingType}
                idPrefix="edit"
                showError={hasSubmitted}
              />

              <TariffLoadPriorityField
                value={loadPriority}
                onChange={setLoadPriority}
                idPrefix="edit"
                showError={hasSubmitted}
              />

              <div className="col-span-full border-t pt-4 space-y-4">
                <p className="text-sm font-medium">{t('pricing.restrictions')}</p>
                <FormField
                  id="edit-restriction-type"
                  label={t('pricing.tariffType')}
                  help={t('pricing.defaultTariffHelper')}
                >
                  <Select
                    id="edit-restriction-type"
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
                    id="edit-tariff-all-day"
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
                    <FormField id="edit-start-time" label={t('pricing.startTime')}>
                      <TimeInput
                        id="edit-start-time"
                        value={startTime}
                        onChange={(value) => {
                          setStartTime(value);
                        }}
                      />
                    </FormField>
                    <FormField id="edit-end-time" label={t('pricing.endTime')}>
                      <TimeInput
                        id="edit-end-time"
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
                          id={`edit-tariff-day-${String(idx)}`}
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
                    <FormField id="edit-start-date" label={t('pricing.startDate')}>
                      <Input
                        id="edit-start-date"
                        value={startDate}
                        onChange={(e) => {
                          setStartDate(e.target.value);
                        }}
                        placeholder="MM-DD"
                      />
                    </FormField>
                    <FormField id="edit-end-date" label={t('pricing.endDate')}>
                      <Input
                        id="edit-end-date"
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
                  <FormField id="edit-threshold" label={t('pricing.thresholdKwh')}>
                    <DecimalInput
                      id="edit-threshold"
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
                    setEditing(false);
                    setHasSubmitted(false);
                  }}
                />
                <SaveButton access={canWrite} isPending={updateMutation.isPending} />
              </div>
            </form>
          ) : (
            <DescriptionList layout="grid">
              <DescriptionItem label={t('common.name')}>{tariff.name}</DescriptionItem>
              <DescriptionItem label={t('common.status')}>
                {tariff.isActive ? (
                  <Badge variant="success">{t('pricing.active')}</Badge>
                ) : (
                  <Badge variant="outline">{t('pricing.inactive')}</Badge>
                )}
              </DescriptionItem>
              <DescriptionItem
                label={t('pricing.tariffType')}
                valueClassName="flex items-center gap-2"
              >
                {tariff.restrictions == null && !tariff.isDefault
                  ? t('pricing.noRestrictionsPlain')
                  : formatRestrictionSummary(tariff.restrictions, restrictionLabels)}
                {tariff.isDefault && (
                  <Badge variant="secondary">{t('pricing.defaultTariff')}</Badge>
                )}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.priority')}>{tariff.priority}</DescriptionItem>
              <DescriptionItem label={t('pricing.chargingType')}>
                {chargingTypeLabel(tariff.chargingType)}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.siteAvailability')}>
                <TariffSitesSummary
                  siteIds={tariff.siteIds}
                  otherSiteCount={tariff.otherSiteCount}
                />
              </DescriptionItem>
              {tariff.chargingType !== 'dc' && (
                <DescriptionItem label={t('pricing.maxCurrent')}>
                  <TariffCurrentLimitText value={tariff.maxCurrentA} />
                </DescriptionItem>
              )}
              <DescriptionItem label={t('pricing.loadPriority')} valueTestId="tariff-load-priority">
                {tariffLoadPriorityInput(tariff.loadPriority)}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.pricePerKwh', { context: taxBasis })}>
                {formatDecimal(tariff.pricePerKwh)}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.pricePerMinute', { context: taxBasis })}>
                {formatDecimal(tariff.pricePerMinute)}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.pricePerSession', { context: taxBasis })}>
                {formatDecimal(tariff.pricePerSession)}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.idleFeePricePerMinute', { context: taxBasis })}>
                {formatDecimal(tariff.idleFeePricePerMinute)}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.reservationFeePerMinute', { context: taxBasis })}>
                {formatDecimal(tariff.reservationFeePerMinute)}
              </DescriptionItem>
              <DescriptionItem label={t('pricing.taxRate')}>
                {tariff.taxRate == null
                  ? t('common.na')
                  : t('invoices.taxRateValue', { rate: formatTaxPercent(tariff.taxRate) })}
              </DescriptionItem>
              <DescriptionItem label={t('common.created')}>
                {formatDateTime(tariff.createdAt, timezone)}
              </DescriptionItem>
              <DescriptionItem label={t('common.lastUpdated')}>
                {formatDateTime(tariff.updatedAt, timezone)}
              </DescriptionItem>
            </DescriptionList>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('common.delete')}
        description={t('pricing.confirmDeleteTariffDesc')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      />
    </DetailPage>
  );
}
