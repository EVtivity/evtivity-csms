// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  numberProblem,
  parseNumberText,
  requireNumberSettingRule,
} from '@evtivity/lib/number-settings';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { DecimalInput } from '@/components/ui/decimal-input';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { formatNumberUpTo } from '@/lib/formatting';

/** The stored value of a number setting as the text of its field, its default when unset. */
export function numberSettingText(
  settings: Record<string, unknown> | undefined,
  key: string,
): string {
  const stored = settings?.[key];
  if (typeof stored === 'number') return String(stored);
  if (typeof stored === 'string' && stored.trim() !== '') return stored;
  const fallback = requireNumberSettingRule(key).default;
  return fallback != null ? String(fallback) : '';
}

/** Why the typed text cannot be saved for this setting, by the rule the API applies too. */
export function numberSettingTextError(
  key: string,
  text: string,
  t: TFunction,
): string | undefined {
  if (text.trim() === '') return t('validation.required');
  const rule = requireNumberSettingRule(key);
  if (numberProblem(rule, parseNumberText(text)) == null) return undefined;
  const range = { min: formatNumberUpTo(rule.min, 2), max: formatNumberUpTo(rule.max, 2) };
  if (rule.decimal === true) return t('validation.numberRange', range);
  return rule.orZero === true
    ? t('validation.zeroOrWholeNumberRange', range)
    : t('validation.wholeNumberRange', range);
}

interface FieldProps {
  settingKey: string;
  id: string;
  label: string;
  help?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  /** Save was pressed: a wrong value shows its error. */
  submitted: boolean;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/** The field of a number setting: its range and its error come from the setting's rule. */
export function NumberSettingField({
  settingKey,
  id,
  label,
  help,
  value,
  onChange,
  submitted,
  disabled,
  className,
}: FieldProps): React.JSX.Element {
  const { t } = useTranslation();
  const rule = requireNumberSettingRule(settingKey);
  return (
    <FormField
      id={id}
      label={label}
      help={help}
      className={className}
      error={submitted ? numberSettingTextError(settingKey, value, t) : undefined}
    >
      {rule.decimal === true ? (
        <DecimalInput
          id={id}
          value={value}
          onChange={onChange}
          allowNegative={rule.min < 0}
          disabled={disabled}
        />
      ) : (
        <Input
          id={id}
          type="number"
          min={rule.orZero === true ? 0 : rule.min}
          max={rule.max}
          step={1}
          value={value}
          disabled={disabled}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      )}
    </FormField>
  );
}

/** One number setting with its own Save button. */
export function NumberSettingForm({
  settings,
  canWrite,
  settingKey,
  id,
  label,
  help,
  className,
}: Pick<FieldProps, 'settingKey' | 'id' | 'label' | 'help' | 'className'> & {
  settings: Record<string, unknown> | undefined;
  canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [submitted, setSubmitted] = useState(false);
  const [form, setForm, takeNextLoad] = useLoadedValues(
    { text: numberSettingText(settings, settingKey) },
    () => {
      setSubmitted(false);
    },
  );
  const mutation = useMutation({
    mutationFn: (value: number) => api.put(`/v1/settings/${settingKey}`, { value }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSubmitted(true);
        if (numberSettingTextError(settingKey, form.text, t) != null) {
          mutation.reset();
          return;
        }
        mutation.mutate(parseNumberText(form.text), {
          onSuccess: () => {
            takeNextLoad(form);
          },
        });
      }}
    >
      <NumberSettingField
        settingKey={settingKey}
        id={id}
        label={label}
        help={help}
        className={className}
        value={form.text}
        submitted={submitted}
        disabled={!canWrite}
        onChange={(text) => {
          setForm({ text });
          mutation.reset();
        }}
      />
      <SaveButton access={canWrite} isPending={mutation.isPending} />
      {mutation.isSuccess && <SavedMessage />}
      {mutation.isError && <SaveError error={mutation.error} />}
    </form>
  );
}
