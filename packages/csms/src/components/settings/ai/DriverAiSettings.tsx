// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useMemo, useState } from 'react';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AI_DRIVER_NUMBER_SETTINGS,
  DEFAULT_DRIVER_AI_EFFORT,
  isAiProviderId,
  parseAiLimitValue,
} from '@evtivity/lib/ai-config';
import type { AiDriverNumberSettingKey } from '@evtivity/lib/ai-config';
import { DRIVER_AI_SETTING_KEYS } from '@evtivity/lib/driver-ai';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AiEffortSelect, AiProviderSelect } from '@/components/ai/AiConfigFields';
import { AiModelField } from '@/components/ai/AiModelField';
import { AiSystemPromptField } from '@/components/ai/AiSystemPromptField';
import { AI_STATUS_KEY } from '@/components/ai/use-ai-status';
import { isCustomModel, isDefaultPrompt, useAiDefaults } from '@/components/ai/use-ai-defaults';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatNumber } from '@/lib/formatting';
import { AiAdvancedOptions, AiPromptSummary } from '../AiAdvancedOptions';
import { providerKeyConfigured, useSaveKeys } from '../ai-settings-save';
import { SavedMessage } from '@/components/saved-message';
import type { Values } from '../ai-settings-save';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { InfoNote } from '@/components/ui/info-note';
import { FieldHint, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

const K = DRIVER_AI_SETTING_KEYS;
const SURFACE_KEYS = [K.provider, K.model, K.effort, K.systemPrompt];
const LIMIT_KEYS = Object.keys(AI_DRIVER_NUMBER_SETTINGS) as AiDriverNumberSettingKey[];

type DriverLimitLabelKey =
  | 'settings.aiDriverSettings.maxCasesPerDriverPerDay'
  | 'settings.aiDriverSettings.feedbackTimeoutHours'
  | 'settings.aiDriverSettings.driverDailyTokens'
  | 'settings.aiDriverSettings.driverPerMinute';

const LIMIT_LABELS: Record<AiDriverNumberSettingKey, DriverLimitLabelKey> = {
  [K.maxCasesPerDriverPerDay]: 'settings.aiDriverSettings.maxCasesPerDriverPerDay',
  [K.feedbackTimeoutHours]: 'settings.aiDriverSettings.feedbackTimeoutHours',
  [K.driverDailyTokens]: 'settings.aiDriverSettings.driverDailyTokens',
  [K.driverPerMinute]: 'settings.aiDriverSettings.driverPerMinute',
};

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return '';
}

export function loadDriverAiValues(settings: Record<string, unknown> | undefined): Values {
  const out: Values = {};
  for (const key of SURFACE_KEYS) out[key] = asString(settings?.[key]);
  if (out[K.effort] === '') out[K.effort] = DEFAULT_DRIVER_AI_EFFORT;
  for (const key of LIMIT_KEYS) {
    const stored = parseAiLimitValue(key, settings?.[key]);
    out[key] = String(stored ?? AI_DRIVER_NUMBER_SETTINGS[key].defaultValue);
  }
  return out;
}

interface DriverAiSettingsProps {
  settings: Record<string, unknown> | undefined;
}

/**
 * Settings > AI > Driver support (plan v0.1.45, 2.12): the `driverAi.*`
 * surface (switch, provider, model, effort, prompt override) with the data
 * warning, and the per-driver limits. Off by default; the portal and the app
 * offer the AI analysis only while it is on and the provider has a key.
 */
export function DriverAiSettings({ settings }: DriverAiSettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // The driver AI settings save through PUT /v1/settings/:key, which checks
  // settings.system:write and access to every site.
  const canWriteAi = useHasPermission('settings.ai:write');
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const canWrite = canWriteAi && canWriteSystem;
  const aiDefaults = useAiDefaults('settings');
  const loaded = useMemo(() => loadDriverAiValues(settings), [settings]);
  // A refetch (the switch, another card's save, window focus) keeps edits in progress.
  const [values, setValues, , base] = useLoadedValues<Values>(loaded);
  // The switch saves on change; a settings reload puts the stored value back.
  const enabledStored = settings?.[K.enabled] === true;
  const [enabled, setEnabled] = useState(enabledStored);
  useEffect(() => {
    setEnabled(enabledStored);
  }, [enabledStored]);

  const set = (key: string) => (value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };

  // An unchanged built-in prompt is saved empty, so later defaults still apply.
  const saveSurface = useSaveKeys(SURFACE_KEYS, base, (key, v) =>
    key === K.systemPrompt && isDefaultPrompt(v, aiDefaults?.driver) ? '' : v,
  );
  const saveLimits = useSaveKeys(LIMIT_KEYS, base, (key, v) =>
    parseAiLimitValue(key as AiDriverNumberSettingKey, v),
  );

  const toggle = useMutation({
    mutationFn: (next: boolean) => api.put(`/v1/settings/${K.enabled}`, { value: next }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: AI_STATUS_KEY });
    },
  });
  const resetPrompt = useMutation({
    mutationFn: () => api.put(`/v1/settings/${K.systemPrompt}`, { value: '' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const provider = values[K.provider] ?? '';
  const providerHasKey =
    provider === '' || !isAiProviderId(provider) || providerKeyConfigured(settings, provider);
  const invalidLimits = LIMIT_KEYS.filter((k) => parseAiLimitValue(k, values[k]) == null);

  function status(m: { isSuccess: boolean; isError: boolean; error: unknown }): React.ReactNode {
    if (m.isError) {
      return <SaveError>{getErrorMessage(m.error, t, 'settings.aiSaveFailed')}</SaveError>;
    }
    if (m.isSuccess) return <SavedMessage>{t('settings.aiSaved')}</SavedMessage>;
    return null;
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.aiSurface.driver.title')}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('settings.aiSurface.driver.description')}
          </p>
        </CardHeader>
        <CardContent className="space-y-6">
          <SettingToggleRow
            id="driverAi-enabled"
            label={t('settings.aiSurface.driver.enabled')}
            checked={enabled}
            disabled={!canWrite || toggle.isPending}
            onCheckedChange={
              canWrite
                ? (checked) => {
                    setEnabled(checked);
                    toggle.mutate(checked);
                  }
                : undefined
            }
          />
          {toggle.isError && (
            <SaveError>{getErrorMessage(toggle.error, t, 'settings.aiSaveFailed')}</SaveError>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
            <FormField id="driverAi-provider" label={t('settings.aiProvider')} as="custom">
              <AiProviderSelect
                id="driverAi-provider"
                allowNone
                disabled={!canWrite}
                value={provider}
                onChange={(next) => {
                  // A listed model belongs to the old provider: back to the default.
                  if (!isCustomModel(aiDefaults, provider, values[K.model] ?? '')) {
                    set(K.model)('');
                  }
                  set(K.provider)(next);
                }}
              />
              {!providerHasKey && (
                <InfoNote tone="warning">{t('settings.aiProviderNoKey')}</InfoNote>
              )}
            </FormField>
            <FormField id="driverAi-model" label={t('settings.aiModel')}>
              <AiModelField
                key={provider}
                id="driverAi-model"
                provider={provider}
                defaults={aiDefaults}
                disabled={!canWrite}
                value={values[K.model] ?? ''}
                onChange={set(K.model)}
              />
            </FormField>
            <FormField
              id="driverAi-effort"
              label={t('settings.aiEffort')}
              help={t('settings.aiEffortHint')}
            >
              <AiEffortSelect
                id="driverAi-effort"
                disabled={!canWrite}
                value={values[K.effort] ?? DEFAULT_DRIVER_AI_EFFORT}
                onChange={set(K.effort)}
              />
            </FormField>
          </div>
          <AiAdvancedOptions
            summary={<AiPromptSummary custom={(values[K.systemPrompt] ?? '') !== ''} />}
            data-testid="driverAi-advanced"
          >
            <AiSystemPromptField
              id="driverAi-system-prompt"
              defaults={aiDefaults?.driver}
              disabled={!canWrite}
              value={values[K.systemPrompt] ?? ''}
              savedValue={loaded[K.systemPrompt] ?? ''}
              onChange={set(K.systemPrompt)}
              resetPending={resetPrompt.isPending}
              onReset={() => {
                resetPrompt.mutate();
              }}
            />
          </AiAdvancedOptions>
          {resetPrompt.isError && (
            <SaveError>{getErrorMessage(resetPrompt.error, t, 'settings.aiSaveFailed')}</SaveError>
          )}
          {canWrite && (
            <div className="flex items-center justify-end gap-4">
              {status(saveSurface)}
              <SaveButton
                access={canWrite}
                isPending={saveSurface.isPending}
                onClick={() => {
                  saveSurface.mutate(values);
                }}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('settings.aiDriverSettings.title')}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('settings.aiDriverSettings.overLimitHelp')}
          </p>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
            {LIMIT_KEYS.map((key) => {
              const { min, max } = AI_DRIVER_NUMBER_SETTINGS[key];
              const invalid = invalidLimits.includes(key);
              const id = `ai-driver-${key.replace(/\./g, '-')}`;
              return (
                <div key={key} className="space-y-2">
                  <Label htmlFor={id} className="leading-6">
                    {t(LIMIT_LABELS[key])}
                  </Label>
                  <Input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min={min}
                    max={max}
                    step={1}
                    disabled={!canWrite}
                    aria-invalid={invalid}
                    invalid={invalid}
                    value={values[key] ?? ''}
                    onChange={(e) => {
                      set(key)(e.target.value);
                    }}
                  />
                  <FieldHint invalid={invalid}>
                    {t('settings.aiLimitRange', {
                      min: formatNumber(min, 0),
                      max: formatNumber(max, 0),
                    })}
                    {key === K.driverDailyTokens && ` ${t('settings.aiLimitZeroNoLimit')}`}
                    {key === K.feedbackTimeoutHours &&
                      ` ${t('settings.aiDriverSettings.feedbackTimeoutHelp')}`}
                  </FieldHint>
                </div>
              );
            })}
          </div>
          {canWrite && (
            <div className="flex items-center justify-end gap-4">
              {status(saveLimits)}
              <SaveButton
                access={canWrite}
                isPending={saveLimits.isPending}
                disabled={invalidLimits.length > 0}
                onClick={() => {
                  saveLimits.mutate(values);
                }}
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
