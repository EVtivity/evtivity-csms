// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AiAlertsBanner } from '@/components/ai/alerts/AiAlertsBanner';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AI_LIMIT_SETTINGS,
  AI_PROVIDER_IDS,
  aiProviderApiKeySettingKey,
  aiProviderBaseUrlSettingKey,
  parseAiLimitValue,
} from '@evtivity/lib/ai-config';
import type { AiLimitSettingKey } from '@evtivity/lib/ai-config';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  AiProviderSelect,
  AiEffortSelect,
  AiToneSelect,
  PROVIDER_LABELS,
} from '@/components/ai/AiConfigFields';
import { AiDataNotice } from '@/components/ai/AiDataNotice';
import { AI_STATUS_KEY } from '@/components/ai/use-ai-status';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { providerKeyConfigured, useSaveKeys } from './ai-settings-save';
import { StoredSecretInput } from './StoredSecretInput';
import { useMfaStatus } from '@/components/profile/mfa-status';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { secretChange, settingSecret } from './stored-secret';
import type { Values } from './ai-settings-save';
import { AiAdvancedOptions, AiPromptSummary } from './AiAdvancedOptions';
import { AiInsightsSettings, AiMcpSettings } from './AiOpsSettings';
import { DriverAiSettings } from './ai/DriverAiSettings';
import { AiUsageTab } from '@/components/ai/usage/AiUsageTab';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTab } from '@/hooks/use-tab';
import {
  AI_SETTINGS_TABS,
  DEFAULT_AI_SETTINGS_TAB,
  resolveAiSettingsTab,
} from './ai-settings-tabs';
import type { AiSettingsTab } from './ai-settings-tabs';
import { AiModelField } from '@/components/ai/AiModelField';
import { AiSystemPromptField } from '@/components/ai/AiSystemPromptField';
import type { AiDefaults } from '@/components/ai/use-ai-defaults';
import { isCustomModel, isDefaultPrompt, useAiDefaults } from '@/components/ai/use-ai-defaults';
import { api } from '@/lib/api';
import { isDataRetentionSettingKey } from '@evtivity/lib/data-retention';
import { DataRetentionLink } from './DataRetentionSettings';
import { useHasAllSiteAccess, useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { SavedMessage } from '@/components/saved-message';
import { formatNumber } from '@/lib/formatting';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { CardSection } from '@/components/ui/card-section';
import { InfoNote } from '@/components/ui/info-note';
import { FieldHint, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

// The conversation retention is edited in Settings > Data Retention.
type LimitKey = Exclude<AiLimitSettingKey, 'ai.conversationRetentionDays'>;
const LIMIT_KEYS = (Object.keys(AI_LIMIT_SETTINGS) as AiLimitSettingKey[]).filter(
  (key): key is LimitKey => !isDataRetentionSettingKey(key),
);

type LimitLabelKey =
  | 'settings.aiLimits.userPerMinute'
  | 'settings.aiLimits.sitePerMinute'
  | 'settings.aiLimits.userDailyTokens'
  | 'settings.aiLimits.maxToolCallsPerTurn'
  | 'settings.aiLimits.attachmentsMaxBytes'
  | 'settings.aiLimits.attachmentsMaxPerMessage'
  | 'settings.aiLimits.companyMonthlyTokens'
  | 'settings.aiLimits.siteMonthlyTokens'
  | 'settings.aiLimits.siteDailyTokens'
  | 'settings.aiLimits.warnPercent';

// Budgets where 0 means no limit (the daily user budget has its own hint).
const ZERO_NO_LIMIT_KEYS: ReadonlySet<LimitKey> = new Set([
  'ai.budget.companyMonthlyTokens',
  'ai.budget.siteMonthlyTokens',
  'ai.budget.siteDailyTokens',
]);

const LIMIT_LABELS: Record<LimitKey, LimitLabelKey> = {
  'ai.rateLimit.userPerMinute': 'settings.aiLimits.userPerMinute',
  'ai.rateLimit.sitePerMinute': 'settings.aiLimits.sitePerMinute',
  'ai.budget.userDailyTokens': 'settings.aiLimits.userDailyTokens',
  'ai.maxToolCallsPerTurn': 'settings.aiLimits.maxToolCallsPerTurn',
  'ai.attachments.maxBytes': 'settings.aiLimits.attachmentsMaxBytes',
  'ai.attachments.maxPerMessage': 'settings.aiLimits.attachmentsMaxPerMessage',
  'ai.budget.companyMonthlyTokens': 'settings.aiLimits.companyMonthlyTokens',
  'ai.budget.siteMonthlyTokens': 'settings.aiLimits.siteMonthlyTokens',
  'ai.budget.siteDailyTokens': 'settings.aiLimits.siteDailyTokens',
  'ai.budget.warnPercent': 'settings.aiLimits.warnPercent',
};

const PROVIDER_KEYS = AI_PROVIDER_IDS.flatMap((p) => [
  aiProviderApiKeySettingKey(p),
  aiProviderBaseUrlSettingKey(p),
]);
const BASE_URL_KEYS = AI_PROVIDER_IDS.map((p) => aiProviderBaseUrlSettingKey(p));

const CHATBOT_KEYS = [
  'chatbotAi.provider',
  'chatbotAi.model',
  'chatbotAi.effort',
  'chatbotAi.systemPrompt',
];
const SUPPORT_KEYS = [
  'supportAi.provider',
  'supportAi.model',
  'supportAi.effort',
  'supportAi.tone',
  'supportAi.systemPrompt',
];

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return '';
}

function loadValues(settings: Record<string, unknown> | undefined): Values {
  const out: Values = {};
  for (const key of [...PROVIDER_KEYS, ...CHATBOT_KEYS, ...SUPPORT_KEYS]) {
    out[key] = asString(settings?.[key]);
  }
  // A stored API key is never shown (security case 759): its field starts empty.
  for (const p of AI_PROVIDER_IDS) out[aiProviderApiKeySettingKey(p)] = '';
  out['chatbotAi.effort'] =
    out['chatbotAi.effort'] !== '' ? (out['chatbotAi.effort'] ?? '') : 'medium';
  out['supportAi.effort'] =
    out['supportAi.effort'] !== '' ? (out['supportAi.effort'] ?? '') : 'medium';
  out['supportAi.tone'] =
    out['supportAi.tone'] !== '' ? (out['supportAi.tone'] ?? '') : 'professional';
  for (const key of LIMIT_KEYS) {
    const stored = parseAiLimitValue(key, settings?.[key]);
    out[key] = String(stored ?? AI_LIMIT_SETTINGS[key].defaultValue);
  }
  return out;
}

interface AiSettingsProps {
  settings: Record<string, unknown> | undefined;
}

interface CardProps extends AiSettingsProps {
  canWrite: boolean;
}

/**
 * Settings > AI, one tab per function: providers and keys (`ai.<provider>.*`),
 * the assistant (`chatbotAi.*`), support drafts (`supportAi.*`), driver
 * support (`driverAi.*`), automatic insights (the `opsAi.*` surface,
 * `aiInsights.*` and the background workers `aiWorkers.*`), MCP (`ai.mcp.*`), and
 * usage and limits (the `ai.*` limits, then the usage dashboard for users with
 * `aiUsage:read` and access to every site). An unknown `sub` opens the default
 * tab, so old `sub=config` links still work.
 */
export function AiSettings({ settings }: AiSettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  // Every AI setting saves through PUT /v1/settings/:key, which checks
  // settings.system:write and access to every site.
  const canWriteAi = useHasPermission('settings.ai:write');
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const canWrite = canWriteAi && canWriteSystem;
  const canReadUsage = useHasPermission('aiUsage:read');
  const allSites = useHasAllSiteAccess();
  const showUsage = canReadUsage && allSites;
  const aiDefaults = useAiDefaults('settings');
  const [sub, setSub] = useTab(DEFAULT_AI_SETTINGS_TAB, 'sub');
  const active = resolveAiSettingsTab(sub);
  // Opened tabs stay mounted (hidden), so unsaved edits survive a tab switch;
  // unopened tabs load nothing.
  const [visited, setVisited] = useState<ReadonlySet<AiSettingsTab>>(() => new Set([active]));
  useEffect(() => {
    setVisited((prev) => (prev.has(active) ? prev : new Set([...prev, active])));
  }, [active]);
  const warnPercent =
    parseAiLimitValue('ai.budget.warnPercent', settings?.['ai.budget.warnPercent']) ??
    AI_LIMIT_SETTINGS['ai.budget.warnPercent'].defaultValue;
  const cardProps = { settings, canWrite };
  return (
    <Tabs value={active} onValueChange={setSub}>
      <AiAlertsBanner placement="settings" className="mb-4" />
      <TabsList>
        {AI_SETTINGS_TABS.map((id) => (
          <TabsTrigger key={id} value={id}>
            {t(`settings.aiTabs.${id}`)}
          </TabsTrigger>
        ))}
      </TabsList>
      <AiTab id="providers" visited={visited} notice>
        <AiProvidersCard {...cardProps} />
      </AiTab>
      <AiTab id="assistant" visited={visited} notice>
        <AiSurfaceCard {...cardProps} surface="chatbot" aiDefaults={aiDefaults} />
      </AiTab>
      <AiTab id="support" visited={visited} notice>
        <AiSurfaceCard {...cardProps} surface="support" aiDefaults={aiDefaults} />
      </AiTab>
      <AiTab id="driver" visited={visited} notice>
        <DriverAiSettings settings={settings} />
      </AiTab>
      <AiTab id="insights" visited={visited} notice>
        <AiInsightsSettings {...cardProps} aiDefaults={aiDefaults} />
      </AiTab>
      <AiTab id="mcp" visited={visited} notice>
        <AiMcpSettings {...cardProps} />
      </AiTab>
      <AiTab id="usage" visited={visited}>
        <AiLimitsCard {...cardProps} />
        {showUsage && <AiUsageTab warnPercent={warnPercent} />}
      </AiTab>
    </Tabs>
  );
}

/** One tab: its short description, the AI data note on surface tabs, then its cards. */
function AiTab({
  id,
  visited,
  notice = false,
  children,
}: {
  id: AiSettingsTab;
  visited: ReadonlySet<AiSettingsTab>;
  notice?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <TabsContent
      value={id}
      keepMounted={visited.has(id)}
      className="mt-4 space-y-6"
      data-testid={`ai-tab-${id}`}
    >
      <p className="text-sm text-muted-foreground">{t(`settings.aiTabs.${id}Description`)}</p>
      {notice && <AiDataNotice />}
      {children}
    </TabsContent>
  );
}

function SaveStatus({
  m,
}: {
  m: { isSuccess: boolean; isError: boolean; error: unknown };
}): React.JSX.Element | null {
  const { t } = useTranslation();
  if (m.isError) {
    return <SaveError>{getErrorMessage(m.error, t, 'settings.aiSaveFailed')}</SaveError>;
  }
  if (m.isSuccess) return <SavedMessage>{t('settings.aiSaved')}</SavedMessage>;
  return null;
}

function useFormValues(settings: Record<string, unknown> | undefined): {
  loaded: Values;
  taken: Values;
  values: Values;
  set: (key: string) => (value: string) => void;
} {
  const loaded = useMemo(() => loadValues(settings), [settings]);
  // A refetch (a toggle, another card's save, window focus) keeps edits in progress.
  const [values, setValues, , taken] = useLoadedValues<Values>(loaded);
  const set = (key: string) => (value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  };
  return { loaded, taken, values, set };
}

/**
 * Providers and keys: one API key per provider, the base URL behind a
 * disclosure. The GET never returns a stored key (security case 759): a stored
 * key shows as configured, typing a key replaces it, and Remove clears it.
 */
function AiProvidersCard({ settings, canWrite }: CardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { taken, values, set } = useFormValues(settings);
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set());
  // A base URL decides where the provider key goes: a change clears the stored
  // key and needs a fresh proof from the session (security case 760).
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [proofFailure, setProofFailure] = useState<ProofRejection | null>(null);
  const [proofAsked, setProofAsked] = useState(false);
  const [proofRound, setProofRound] = useState(0);
  const movedUrls = BASE_URL_KEYS.filter(
    (k) => (values[k] ?? '').trim() !== (taken[k] ?? '').trim(),
  );
  const needsProof = proofKinds.length > 0 && movedUrls.length > 0;
  // Base URLs compared with the values this form loaded. An API key goes only
  // when typed or removed, so a key another user rotated since stays.
  const save = useSaveKeys(
    BASE_URL_KEYS,
    taken,
    (_k, v) => v.trim(),
    (current) =>
      AI_PROVIDER_IDS.flatMap((p) => {
        const keyKey = aiProviderApiKeySettingKey(p);
        const change = secretChange(
          current[keyKey] ?? '',
          settingSecret(settings, keyKey),
          removing.has(keyKey),
          taken[keyKey] ?? '',
        );
        return change !== undefined ? [[keyKey, change] as const] : [];
      }),
    () => (needsProof && proof != null ? { proof } : undefined),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.aiProvidersTitle')}</CardTitle>
        <p className="text-sm text-muted-foreground">{t('settings.aiProvidersDescription')}</p>
      </CardHeader>
      <CardContent className="space-y-6">
        {AI_PROVIDER_IDS.map((p) => {
          const keyKey = aiProviderApiKeySettingKey(p);
          const urlKey = aiProviderBaseUrlSettingKey(p);
          const baseUrl = values[urlKey] ?? '';
          const keyDropped =
            movedUrls.includes(urlKey) &&
            settingSecret(settings, keyKey).configured &&
            (values[keyKey] ?? '').trim() === '';
          return (
            <CardSection as="fieldset" key={p} className="space-y-4">
              <legend className="px-1 text-sm font-medium">{PROVIDER_LABELS[p]}</legend>
              <FormField id={`ai-${p}-key`} label={t('settings.aiApiKey')}>
                <StoredSecretInput
                  id={`ai-${p}-key`}
                  canWrite={canWrite}
                  value={values[keyKey] ?? ''}
                  onChange={set(keyKey)}
                  secret={settingSecret(settings, keyKey)}
                  removing={removing.has(keyKey)}
                  onRemovingChange={(on) => {
                    setRemoving((prev) => {
                      const next = new Set(prev);
                      if (on) next.add(keyKey);
                      else next.delete(keyKey);
                      return next;
                    });
                  }}
                />
              </FormField>
              <AiAdvancedOptions
                summary={baseUrl !== '' ? baseUrl : t('settings.aiBaseUrlDefaultSummary')}
                data-testid={`ai-${p}-advanced`}
              >
                <FormField
                  id={`ai-${p}-base-url`}
                  label={t('settings.aiBaseUrl')}
                  help={t('settings.aiBaseUrlHint')}
                >
                  <Input
                    id={`ai-${p}-base-url`}
                    type="url"
                    inputMode="url"
                    placeholder="https://"
                    disabled={!canWrite}
                    value={baseUrl}
                    onChange={(e) => {
                      set(urlKey)(e.target.value);
                    }}
                  />
                </FormField>
              </AiAdvancedOptions>
              {movedUrls.includes(urlKey) && (
                <InfoNote tone="warning">
                  {keyDropped
                    ? t('settings.aiBaseUrlKeyCleared')
                    : t('settings.aiBaseUrlPersonalKeysCleared')}
                </InfoNote>
              )}
            </CardSection>
          );
        })}
        {canWrite && needsProof && (
          <FactorProofField
            key={`ai-providers-${String(proofRound)}`}
            idPrefix="ai-providers-proof"
            kinds={proofKinds}
            codeMethod={mfaStatus?.mfaMethod ?? null}
            description={t('settings.aiBaseUrlProofHint')}
            onChange={setProof}
            rejection={proofFailure}
            showMissing={proofAsked}
          />
        )}
        {canWrite && (
          <div className="flex items-center justify-end gap-4">
            <SaveStatus m={save} />
            <SaveButton
              access={canWrite}
              isPending={save.isPending}
              onClick={() => {
                if (needsProof && proof == null) {
                  setProofAsked(true);
                  return;
                }
                save.mutate(values, {
                  onError: (err: unknown) => {
                    setProofFailure(proofRejection(err));
                  },
                  onSuccess: () => {
                    // The reload never returns a key: clear the typed keys and removals.
                    setRemoving(new Set());
                    for (const p of AI_PROVIDER_IDS) set(aiProviderApiKeySettingKey(p))('');
                    setProof(null);
                    setProofAsked(false);
                    setProofFailure(null);
                    setProofRound((n) => n + 1);
                  },
                });
              }}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The assistant or support drafts surface: switch, provider, model, effort, prompt. */
function AiSurfaceCard({
  settings,
  canWrite,
  surface,
  aiDefaults,
}: CardProps & {
  surface: 'chatbot' | 'support';
  aiDefaults: AiDefaults | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const prefix = surface === 'chatbot' ? 'chatbotAi' : 'supportAi';
  const { loaded, taken, values, set } = useFormValues(settings);
  const enabledStored = settings?.[`${prefix}.enabled`] === true;
  const [enabled, setEnabled] = useState(enabledStored);
  useEffect(() => {
    setEnabled(enabledStored);
  }, [enabledStored]);

  // An unchanged built-in prompt is saved empty, so later defaults still apply.
  const surfaceValue = (key: string, v: string): unknown =>
    key === `${prefix}.systemPrompt` && isDefaultPrompt(v, aiDefaults?.[surface]) ? '' : v;
  const save = useSaveKeys(
    surface === 'chatbot' ? CHATBOT_KEYS : SUPPORT_KEYS,
    taken,
    surfaceValue,
  );
  const resetPrompt = useMutation({
    mutationFn: () => api.put(`/v1/settings/${prefix}.systemPrompt`, { value: '' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });
  const toggle = useMutation({
    mutationFn: (on: boolean) => api.put(`/v1/settings/${prefix}.enabled`, { value: on }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['security-public'] });
      void queryClient.invalidateQueries({ queryKey: AI_STATUS_KEY });
    },
  });

  const providerValue = values[`${prefix}.provider`] ?? '';
  const providerHasKey = providerValue === '' || providerKeyConfigured(settings, providerValue);
  const prompt = values[`${prefix}.systemPrompt`] ?? '';
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(`settings.aiSurface.${surface}.title`)}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {t(`settings.aiSurface.${surface}.description`)}
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        <SettingToggleRow
          id={`${prefix}-enabled`}
          label={t(`settings.aiSurface.${surface}.enabled`)}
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
          <FormField id={`${prefix}-provider`} label={t('settings.aiProvider')} as="custom">
            <AiProviderSelect
              id={`${prefix}-provider`}
              allowNone
              disabled={!canWrite}
              value={providerValue}
              onChange={(next) => {
                // A listed model belongs to the old provider: back to the default.
                const model = values[`${prefix}.model`] ?? '';
                if (!isCustomModel(aiDefaults, providerValue, model)) {
                  set(`${prefix}.model`)('');
                }
                set(`${prefix}.provider`)(next);
              }}
            />
            {!providerHasKey && <InfoNote tone="warning">{t('settings.aiProviderNoKey')}</InfoNote>}
          </FormField>
          <FormField id={`${prefix}-model`} label={t('settings.aiModel')}>
            <AiModelField
              key={providerValue}
              id={`${prefix}-model`}
              provider={providerValue}
              defaults={aiDefaults}
              disabled={!canWrite}
              value={values[`${prefix}.model`] ?? ''}
              onChange={set(`${prefix}.model`)}
            />
          </FormField>
          <FormField
            id={`${prefix}-effort`}
            label={t('settings.aiEffort')}
            help={t('settings.aiEffortHint')}
          >
            <AiEffortSelect
              id={`${prefix}-effort`}
              disabled={!canWrite}
              value={values[`${prefix}.effort`] ?? 'medium'}
              onChange={set(`${prefix}.effort`)}
            />
          </FormField>
          {surface === 'support' && (
            <FormField id="supportAi-tone" label={t('settings.aiTone')}>
              <AiToneSelect
                id="supportAi-tone"
                disabled={!canWrite}
                value={values['supportAi.tone'] ?? 'professional'}
                onChange={set('supportAi.tone')}
              />
            </FormField>
          )}
        </div>
        <AiAdvancedOptions
          summary={<AiPromptSummary custom={prompt !== ''} />}
          data-testid={`${prefix}-advanced`}
        >
          <AiSystemPromptField
            id={`${prefix}-system-prompt`}
            defaults={aiDefaults?.[surface]}
            disabled={!canWrite}
            value={prompt}
            savedValue={loaded[`${prefix}.systemPrompt`] ?? ''}
            onChange={set(`${prefix}.systemPrompt`)}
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
            <SaveStatus m={save} />
            <SaveButton
              access={canWrite}
              isPending={save.isPending}
              onClick={() => {
                save.mutate(values);
              }}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Rate limits and token budgets (`ai.*`). */
function AiLimitsCard({ settings, canWrite }: CardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { taken, values, set } = useFormValues(settings);
  const save = useSaveKeys(LIMIT_KEYS, taken, (k, v) =>
    parseAiLimitValue(k as AiLimitSettingKey, v),
  );
  const invalidLimits = LIMIT_KEYS.filter((k) => parseAiLimitValue(k, values[k]) == null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.aiLimitsTitle')}</CardTitle>
        <p className="text-sm text-muted-foreground">{t('settings.aiLimitsDescription')}</p>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
          {LIMIT_KEYS.map((key) => {
            const { min, max } = AI_LIMIT_SETTINGS[key];
            const invalid = invalidLimits.includes(key);
            const id = `ai-limit-${key.replace(/\./g, '-')}`;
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
                  {key === 'ai.budget.userDailyTokens' && ` ${t('settings.aiLimitZeroNoBudget')}`}
                  {ZERO_NO_LIMIT_KEYS.has(key) && ` ${t('settings.aiLimitZeroNoLimit')}`}
                </FieldHint>
              </div>
            );
          })}
        </div>
        <DataRetentionLink />
        {canWrite && (
          <div className="flex items-center justify-end gap-4">
            <SaveStatus m={save} />
            <SaveButton
              access={canWrite}
              isPending={save.isPending}
              disabled={invalidLimits.length > 0}
              onClick={() => {
                save.mutate(values);
              }}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
