// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { DecimalInput } from '@/components/ui/decimal-input';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { TimeInput } from '@/components/ui/time-input';
import {
  isRestrictionType,
  type RestrictionErrors,
  type RestrictionFields,
  type RestrictionType,
} from '@/lib/tariff-restrictions';

interface TariffRestrictionFieldsProps {
  idPrefix: string;
  type: RestrictionType;
  onTypeChange: (type: RestrictionType) => void;
  fields: RestrictionFields;
  onChange: (fields: RestrictionFields) => void;
  /** Whether the tariff applies to every charging type and site (names the default tariff). */
  appliesToAll: boolean;
  /** The errors to show, none before the first submit. */
  errors: RestrictionErrors;
}

/** The Tariff Type select and its fields, on the create and the edit form of a tariff. */
export function TariffRestrictionFields({
  idPrefix,
  type,
  onTypeChange,
  fields,
  onChange,
  appliesToAll,
  errors,
}: TariffRestrictionFieldsProps): React.JSX.Element {
  const { t } = useTranslation();
  const set = <K extends keyof RestrictionFields>(key: K, value: RestrictionFields[K]): void => {
    onChange({ ...fields, [key]: value });
  };
  const error = (key: keyof RestrictionErrors): string | undefined => {
    const message = errors[key];
    return message == null ? undefined : t(message);
  };
  const dayLabels = [
    t('pricing.sunday'),
    t('pricing.monday'),
    t('pricing.tuesday'),
    t('pricing.wednesday'),
    t('pricing.thursday'),
    t('pricing.friday'),
    t('pricing.saturday'),
  ];

  return (
    <div className="col-span-full border-t pt-4 space-y-4">
      <p className="text-sm font-medium">{t('pricing.restrictions')}</p>
      <FormField
        id={`${idPrefix}-restriction-type`}
        label={t('pricing.tariffType')}
        help={t('pricing.defaultTariffHelper')}
      >
        <Select
          id={`${idPrefix}-restriction-type`}
          value={type}
          onChange={(e) => {
            if (isRestrictionType(e.target.value)) onTypeChange(e.target.value);
          }}
        >
          <option value="default">
            {appliesToAll ? t('pricing.noRestrictions') : t('pricing.noRestrictionsPlain')}
          </option>
          <option value="time">{t('pricing.timeRange')}</option>
          <option value="dayTime">{t('pricing.dayOfWeek')}</option>
          <option value="seasonal">{t('pricing.dateRange')}</option>
          <option value="holiday">{t('pricing.holiday')}</option>
          <option value="energy">{t('pricing.energyThreshold')}</option>
        </Select>
      </FormField>

      {type !== 'default' && type !== 'energy' && (
        <p className="text-xs text-muted-foreground">{t('pricing.siteTimeZoneHelper')}</p>
      )}

      {type === 'dayTime' && (
        <CheckboxField
          id={`${idPrefix}-all-day`}
          label={t('pricing.allDay')}
          labelClassName="font-normal leading-5 cursor-pointer"
          rowClassName="gap-1.5"
          checked={fields.allDay}
          onChange={() => {
            set('allDay', !fields.allDay);
          }}
        />
      )}

      {(type === 'time' || (type === 'dayTime' && !fields.allDay)) && (
        <div className="grid grid-cols-2 gap-4 items-start">
          <FormField
            id={`${idPrefix}-start-time`}
            label={t('pricing.startTime')}
            error={error('startTime')}
          >
            <TimeInput
              id={`${idPrefix}-start-time`}
              value={fields.startTime}
              onChange={(value) => {
                set('startTime', value);
              }}
            />
          </FormField>
          <FormField
            id={`${idPrefix}-end-time`}
            label={t('pricing.endTime')}
            error={error('endTime')}
          >
            <TimeInput
              id={`${idPrefix}-end-time`}
              value={fields.endTime}
              onChange={(value) => {
                set('endTime', value);
              }}
            />
          </FormField>
          <p className="col-span-full text-xs text-muted-foreground">
            {t('pricing.timeRangeHelper')}
          </p>
        </div>
      )}

      {type === 'dayTime' && (
        <FormField
          id={`${idPrefix}-day-of-week`}
          label={t('pricing.dayOfWeek')}
          as="group"
          help={t('pricing.dayWindowHint')}
          error={error('days')}
        >
          <div className="flex flex-wrap items-start gap-3">
            {dayLabels.map((label, day) => (
              <CheckboxField
                key={day}
                id={`${idPrefix}-day-${String(day)}`}
                label={label}
                labelClassName="font-normal leading-5 cursor-pointer"
                rowClassName="gap-1.5"
                checked={fields.days.includes(day)}
                onChange={() => {
                  set(
                    'days',
                    fields.days.includes(day)
                      ? fields.days.filter((d) => d !== day)
                      : [...fields.days, day],
                  );
                }}
              />
            ))}
          </div>
        </FormField>
      )}

      {type === 'seasonal' && (
        <div className="grid grid-cols-2 gap-4 items-start">
          <FormField
            id={`${idPrefix}-start-date`}
            label={t('pricing.startDate')}
            error={error('startDate')}
          >
            <Input
              id={`${idPrefix}-start-date`}
              value={fields.startDate}
              onChange={(e) => {
                set('startDate', e.target.value);
              }}
              placeholder="MM-DD"
            />
          </FormField>
          <FormField
            id={`${idPrefix}-end-date`}
            label={t('pricing.endDate')}
            error={error('endDate')}
          >
            <Input
              id={`${idPrefix}-end-date`}
              value={fields.endDate}
              onChange={(e) => {
                set('endDate', e.target.value);
              }}
              placeholder="MM-DD"
            />
          </FormField>
          <p className="col-span-full text-xs text-muted-foreground">
            {t('pricing.dateRangeHelper')}
          </p>
        </div>
      )}

      {type === 'holiday' && (
        <p className="text-sm text-muted-foreground">{t('pricing.holidayDescription')}</p>
      )}

      {type === 'energy' && (
        <FormField
          id={`${idPrefix}-threshold`}
          label={t('pricing.thresholdKwh')}
          error={error('thresholdKwh')}
        >
          <DecimalInput
            id={`${idPrefix}-threshold`}
            value={fields.thresholdKwh}
            onChange={(value) => {
              set('thresholdKwh', value);
            }}
            placeholder="50"
          />
        </FormField>
      )}
    </div>
  );
}
