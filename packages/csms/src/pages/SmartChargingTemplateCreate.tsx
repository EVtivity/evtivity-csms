// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { endNotAfterStart } from '@/lib/date-time-range';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Card, CardContent } from '@/components/ui/card';
import { DetailPage } from '@/components/ui/detail-page';
import {
  stopsCharging,
  TimeSlotEditor,
  timeSlotsError,
  type SchedulePeriod,
} from '@/components/smart-charging/TimeSlotEditor';
import { StopChargingConfirm } from '@/components/smart-charging/StopChargingConfirm';
import { templateNumberErrors } from '@/components/smart-charging/template-number-errors';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { TEMPLATE_NAME_MAX_LENGTH, TEMPLATE_PROFILE_ID_MAX } from '@evtivity/lib/template-limits';
import { zonedDay, zonedInputToIso } from '@evtivity/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { useCreatedToast } from '@/components/saved-message';
import { useHasAllSiteAccess } from '@/lib/auth';
import { HelpTip } from '@/components/ui/help-tip';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { OCPP_VERSION_OPTIONS } from '@/lib/ocpp-version-options';
import { SectionHeading } from '@/components/ui/section-heading';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

type OcppVersion = '2.1' | '1.6';

const PURPOSES_21 = [
  'ChargingStationMaxProfile',
  'TxDefaultProfile',
  'PriorityCharging',
  'LocalGeneration',
];

// Templates store the 2.1 purpose names; the OCPP server sends
// ChargingStationMaxProfile to a 1.6 station as ChargePointMaxProfile.
const PURPOSES_16 = ['ChargingStationMaxProfile', 'TxDefaultProfile'];

interface FilterOptions {
  sites: { id: string; name: string }[];
  vendors: { id: string; name: string }[];
  models: string[];
  nextProfileId: number;
}

interface CreatedTemplate {
  id: string;
}

export function SmartChargingTemplateCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [ocppVersion, setOcppVersion] = useState<OcppVersion>('2.1');
  const [profilePurpose, setProfilePurpose] = useState('ChargingStationMaxProfile');
  const [profileKind, setProfileKind] = useState('Absolute');
  const [recurrencyKind, setRecurrencyKind] = useState('Daily');
  // Null until the operator types one: the first free id is offered.
  const [profileIdInput, setProfileIdInput] = useState<string | null>(null);
  const [stackLevel, setStackLevel] = useState(0);
  const [evseId, setEvseId] = useState(0);
  const [chargingRateUnit, setChargingRateUnit] = useState<'W' | 'A'>('W');
  const [startSchedule, setStartSchedule] = useState(
    () => `${zonedDay(new Date(), timezone)}T00:00`,
  );
  const [duration, setDuration] = useState('');
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [schedulePeriods, setSchedulePeriods] = useState<SchedulePeriod[]>([]);
  const [filterSiteId, setFilterSiteId] = useState('');
  const [filterVendorId, setFilterVendorId] = useState('');
  const [filterModel, setFilterModel] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);

  const { data: filterOptions } = useQuery({
    queryKey: ['smart-charging-filter-options'],
    queryFn: () => api.get<FilterOptions>('/v1/smart-charging/filter-options'),
  });

  const profileIdText = profileIdInput ?? String(filterOptions?.nextProfileId ?? '');
  const profileId = Number(profileIdText);

  const createMutation = useCreateMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<CreatedTemplate>('/v1/smart-charging/templates', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['smart-charging-templates'] });
      createdToast();
      void navigate(`/smart-charging/${created.id}`);
    },
  });

  const purposes = ocppVersion === '1.6' ? PURPOSES_16 : PURPOSES_21;

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = t('validation.required');
    else if (name.length > TEMPLATE_NAME_MAX_LENGTH) {
      errors.name = t('validation.maxLength', { max: TEMPLATE_NAME_MAX_LENGTH });
    }
    // A template without a site targets every site.
    if (!hasAllSiteAccess && filterSiteId === '') {
      errors.filterSiteId = t('validation.selectRequired');
    }
    // Absolute and Recurring profiles both need a start (OCPP 2.1 K01.FR.40).
    if (!startSchedule) {
      errors.startSchedule = t('validation.required');
    }
    if (endNotAfterStart(validFrom, validTo, timezone))
      errors.validTo = t('validation.endAfterStart');
    const slotError = timeSlotsError(schedulePeriods, ocppVersion, t);
    if (slotError != null) errors.schedulePeriods = slotError;
    return {
      ...errors,
      ...templateNumberErrors({ profileId: profileIdText, stackLevel, evseId, duration }, t),
    };
  }

  const clientErrors = getValidationErrors();
  // Access to every site can end while the form is open: the API answers like for an unknown record.
  const { errors, saveError } = useFormErrors(
    createMutation,
    clientErrors,
    {
      name,
      description,
      ocppVersion,
      profilePurpose,
      profileKind,
      recurrencyKind,
      profileId,
      stackLevel,
      evseId,
      chargingRateUnit,
      schedulePeriods,
      startSchedule,
      duration,
      validFrom,
      validTo,
      targetFilter: [filterSiteId, filterVendorId, filterModel],
    },
    { TEMPLATE_NOT_FOUND: ['targetFilter', t('configTemplates.siteNeeded')] },
  );

  function handleVersionChange(version: OcppVersion): void {
    if (version === ocppVersion) return;
    setOcppVersion(version);
    const newPurposes = version === '1.6' ? PURPOSES_16 : PURPOSES_21;
    if (!newPurposes.includes(profilePurpose)) {
      setProfilePurpose(newPurposes[0] ?? '');
    }
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    if (stopsCharging(schedulePeriods)) {
      setConfirmStop(true);
      return;
    }
    create();
  }

  function create(): void {
    const body: Record<string, unknown> = {
      name,
      ocppVersion,
      profilePurpose,
      profileKind,
      profileId,
      stackLevel,
      evseId,
      chargingRateUnit,
      schedulePeriods,
    };
    if (description.trim() !== '') body.description = description;
    if (profileKind === 'Recurring') body.recurrencyKind = recurrencyKind;
    if (startSchedule) body.startSchedule = zonedInputToIso(startSchedule, timezone);
    if (duration) body.duration = parseInt(duration, 10);
    if (validFrom) body.validFrom = zonedInputToIso(validFrom, timezone);
    if (validTo) body.validTo = zonedInputToIso(validTo, timezone);

    const filter: Record<string, string> = {};
    if (filterSiteId) filter.siteId = filterSiteId;
    if (filterVendorId) filter.vendorId = filterVendorId;
    if (filterModel) filter.model = filterModel;
    if (Object.keys(filter).length > 0) body.targetFilter = filter;

    createMutation.mutate(body);
  }

  return (
    <DetailPage backTo="/smart-charging" title={t('smartCharging.createTitle')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField id="sc-name" label={t('common.name')} error={hasSubmitted && errors.name}>
              <Input
                id="sc-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>

            <FormField
              id="sc-description"
              label={t('common.description')}
              error={hasSubmitted && errors.description}
            >
              <Input
                id="sc-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
              />
            </FormField>

            <FormField
              id="field-smart-charging-ocpp-version"
              label={t('smartCharging.ocppVersion')}
              as="group"
              error={hasSubmitted && errors.ocppVersion}
            >
              <SegmentedControl
                aria-label={t('smartCharging.ocppVersion')}
                value={ocppVersion}
                onValueChange={handleVersionChange}
                options={OCPP_VERSION_OPTIONS}
              />
            </FormField>

            <div
              className={`grid grid-cols-1 items-start gap-4 ${profileKind === 'Recurring' ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}
            >
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="sc-purpose">{t('smartCharging.profilePurpose')}</Label>
                  <HelpTip content={t('smartCharging.tooltips.profilePurpose')} />
                </div>
                <Select
                  id="sc-purpose"
                  value={profilePurpose}
                  onChange={(e) => {
                    setProfilePurpose(e.target.value);
                  }}
                >
                  {purposes.map((p) => (
                    <option key={p} value={p}>
                      {t(`smartCharging.purposes.${p}`, { defaultValue: p })}
                    </option>
                  ))}
                </Select>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="sc-kind">{t('smartCharging.profileKind')}</Label>
                  <HelpTip content={t('smartCharging.tooltips.profileKind')} />
                </div>
                <Select
                  id="sc-kind"
                  value={profileKind}
                  onChange={(e) => {
                    setProfileKind(e.target.value);
                  }}
                >
                  <option value="Absolute">{t('smartCharging.kinds.Absolute')}</option>
                  <option value="Recurring">{t('smartCharging.kinds.Recurring')}</option>
                </Select>
              </div>

              {profileKind === 'Recurring' && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="sc-recurrency">{t('smartCharging.recurrencyKind')}</Label>
                    <HelpTip content={t('smartCharging.tooltips.recurrencyKind')} />
                  </div>
                  <Select
                    id="sc-recurrency"
                    value={recurrencyKind}
                    onChange={(e) => {
                      setRecurrencyKind(e.target.value);
                    }}
                  >
                    <option value="Daily">{t('smartCharging.recurrence.Daily')}</option>
                    <option value="Weekly">{t('smartCharging.recurrence.Weekly')}</option>
                  </Select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-start">
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="sc-profile-id">{t('smartCharging.profileId')}</Label>
                  <HelpTip content={t('smartCharging.tooltips.profileId')} />
                </div>
                <Input
                  id="sc-profile-id"
                  type="number"
                  min={1}
                  max={TEMPLATE_PROFILE_ID_MAX}
                  value={profileIdText}
                  invalid={hasSubmitted && errors.profileId != null}
                  aria-describedby="sc-profile-id-error"
                  onChange={(e) => {
                    setProfileIdInput(e.target.value);
                  }}
                />
                {hasSubmitted && errors.profileId != null && (
                  <FieldError id="sc-profile-id-error">{errors.profileId}</FieldError>
                )}
              </div>
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="sc-stack-level">{t('smartCharging.stackLevel')}</Label>
                  <HelpTip content={t('smartCharging.tooltips.stackLevel')} />
                </div>
                <Input
                  id="sc-stack-level"
                  type="number"
                  min={0}
                  value={stackLevel}
                  invalid={hasSubmitted && errors.stackLevel != null}
                  aria-describedby="sc-stack-level-error"
                  onChange={(e) => {
                    setStackLevel(e.target.value === '' ? 0 : parseInt(e.target.value, 10));
                  }}
                />
                {hasSubmitted && errors.stackLevel != null && (
                  <FieldError id="sc-stack-level-error">{errors.stackLevel}</FieldError>
                )}
              </div>
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="sc-evse-id">{t('smartCharging.evseId')}</Label>
                  <HelpTip content={t('smartCharging.tooltips.evseId')} />
                </div>
                <Input
                  id="sc-evse-id"
                  type="number"
                  min={0}
                  value={evseId}
                  invalid={hasSubmitted && errors.evseId != null}
                  aria-describedby="sc-evse-id-error"
                  onChange={(e) => {
                    setEvseId(e.target.value === '' ? 0 : parseInt(e.target.value, 10));
                  }}
                />
                {hasSubmitted && errors.evseId != null && (
                  <FieldError id="sc-evse-id-error">{errors.evseId}</FieldError>
                )}
              </div>
              <FormField
                id="sc-rate-unit"
                label={t('smartCharging.chargingRateUnit')}
                error={hasSubmitted && errors.chargingRateUnit}
              >
                <Select
                  id="sc-rate-unit"
                  value={chargingRateUnit}
                  onChange={(e) => {
                    setChargingRateUnit(e.target.value as 'W' | 'A');
                  }}
                >
                  <option value="W">W (Watts)</option>
                  <option value="A">A (Amperes)</option>
                </Select>
              </FormField>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-start">
              <FormField
                id="sc-start-schedule"
                label={t('smartCharging.startSchedule')}
                error={hasSubmitted && errors.startSchedule}
              >
                <DateTimeInput
                  id="sc-start-schedule"
                  value={startSchedule}
                  onChange={(value) => {
                    setStartSchedule(value);
                  }}
                  invalid={hasSubmitted && errors.startSchedule != null}
                />
              </FormField>
              <DateTimeRangeControl
                id="sc-valid"
                layout="fields"
                from={validFrom}
                to={validTo}
                onFromChange={setValidFrom}
                onToChange={setValidTo}
                labels={{ from: t('smartCharging.validFrom'), to: t('smartCharging.validTo') }}
              />
              <FormField
                id="sc-duration"
                label={t('smartCharging.durationSeconds')}
                error={hasSubmitted && errors.duration}
              >
                <Input
                  id="sc-duration"
                  type="number"
                  min={1}
                  value={duration}
                  placeholder="86400"
                  onChange={(e) => {
                    setDuration(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <TimeSlotEditor
              periods={schedulePeriods}
              onChange={setSchedulePeriods}
              showErrors={hasSubmitted}
              rateUnit={chargingRateUnit}
              ocppVersion={ocppVersion}
              startSchedule={startSchedule ? zonedInputToIso(startSchedule, timezone) : null}
              timezone={timezone}
            />

            <SectionHeading
              className="pt-2"
              title={t('smartCharging.targetFilter')}
              description={t('configTemplates.targetFilterHelp')}
            />
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <FormField
                id="sc-filter-site"
                label={t('configTemplates.site')}
                error={hasSubmitted && (errors.filterSiteId ?? errors.targetFilter)}
              >
                <Select
                  id="sc-filter-site"
                  value={filterSiteId}
                  onChange={(e) => {
                    setFilterSiteId(e.target.value);
                  }}
                >
                  <option value="">
                    {hasAllSiteAccess ? t('configTemplates.allSites') : t('common.select')}
                  </option>
                  {filterOptions?.sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id="sc-filter-vendor" label={t('configTemplates.vendor')}>
                <Select
                  id="sc-filter-vendor"
                  value={filterVendorId}
                  onChange={(e) => {
                    setFilterVendorId(e.target.value);
                  }}
                >
                  <option value="">{t('configTemplates.allVendors')}</option>
                  {filterOptions?.vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id="sc-filter-model" label={t('configTemplates.model')}>
                <Select
                  id="sc-filter-model"
                  value={filterModel}
                  onChange={(e) => {
                    setFilterModel(e.target.value);
                  }}
                >
                  <option value="">{t('configTemplates.allModels')}</option>
                  {filterOptions?.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <div className="flex items-center justify-end gap-3">
              {saveError != null && (
                <SaveError>
                  {getApiErrorCode(saveError) === 'PROFILE_ID_IN_USE'
                    ? t('smartCharging.errors.profileIdInUse')
                    : getErrorMessage(saveError, t)}
                </SaveError>
              )}
              <CancelButton
                onClick={() => {
                  void navigate('/smart-charging');
                }}
              />
              <CreateButton
                access="smartCharging:write"
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
      <StopChargingConfirm open={confirmStop} onOpenChange={setConfirmStop} onConfirm={create} />
    </DetailPage>
  );
}
