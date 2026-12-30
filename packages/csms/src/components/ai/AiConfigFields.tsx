// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AI_EFFORTS,
  AI_PROVIDER_IDS,
  AI_PROVIDER_LABELS,
  AI_SUPPORT_TONES,
  DEFAULT_AI_EFFORT,
  DEFAULT_AI_SUPPORT_TONE,
  isAiEffort,
  isAiProviderId,
  isAiSupportTone,
} from '@evtivity/lib/ai-config';
import type { AiEffort, AiProviderId, AiSupportTone } from '@evtivity/lib/ai-config';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { AI_STATUS_KEY } from './use-ai-status';
import { StoredSecretInput } from '@/components/settings/StoredSecretInput';
import { secretChange, secretField, type StoredSecret } from '@/components/settings/stored-secret';
import { AiModelField } from './AiModelField';
import { AiSystemPromptField } from './AiSystemPromptField';
import { SavedMessage } from '@/components/saved-message';
import { isCustomModel, isDefaultPrompt, useAiDefaults } from './use-ai-defaults';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/** Product names, the same in every language. */
export const PROVIDER_LABELS: Readonly<Record<AiProviderId, string>> = AI_PROVIDER_LABELS;

interface SelectFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Marks the control invalid (set by `FormField`). */
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
}

export function AiProviderSelect({
  id,
  value,
  onChange,
  disabled,
  invalid,
  'aria-describedby': describedBy,
  allowNone = false,
}: SelectFieldProps & { allowNone?: boolean }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Select
      id={id}
      invalid={invalid}
      aria-describedby={describedBy}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    >
      {allowNone && <option value="">{t('settings.aiProviderNone')}</option>}
      {AI_PROVIDER_IDS.map((p) => (
        <option key={p} value={p}>
          {PROVIDER_LABELS[p]}
        </option>
      ))}
    </Select>
  );
}

export function AiEffortSelect({
  id,
  value,
  onChange,
  disabled,
  invalid,
  'aria-describedby': describedBy,
}: SelectFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Select
      id={id}
      invalid={invalid}
      aria-describedby={describedBy}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    >
      {AI_EFFORTS.map((e) => (
        <option key={e} value={e}>
          {t(`settings.aiEfforts.${e}`)}
        </option>
      ))}
    </Select>
  );
}

export function AiToneSelect({
  id,
  value,
  onChange,
  disabled,
  invalid,
  'aria-describedby': describedBy,
}: SelectFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Select
      id={id}
      invalid={invalid}
      aria-describedby={describedBy}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    >
      {AI_SUPPORT_TONES.map((tone) => (
        <option key={tone} value={tone}>
          {t(`settings.aiTones.${tone}`)}
        </option>
      ))}
    </Select>
  );
}

interface PersonalAiConfig {
  configured: boolean;
  provider: string | null;
  /** Always null: a stored key is never returned (security case 759). */
  apiKey: null;
  apiKeyConfigured: boolean;
  model: string | null;
  effort: string | null;
  systemPrompt: string | null;
  tone?: string | null;
}

interface PersonalAiValues {
  provider: AiProviderId;
  model: string;
  effort: AiEffort;
  tone: AiSupportTone;
  systemPrompt: string;
}

interface PersonalAiConfigCardProps {
  surface: 'chatbot' | 'support';
}

const ENDPOINTS = {
  chatbot: '/v1/users/me/chatbot-ai-config',
  support: '/v1/users/me/support-ai-config',
} as const;

/**
 * A user's own provider, key, model, effort and prompt for one AI surface
 * (`chatbot_ai_configs`). It overrides the system settings for that user.
 */
export function PersonalAiConfigCard({ surface }: PersonalAiConfigCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const endpoint = ENDPOINTS[surface];
  const queryKey = [surface === 'chatbot' ? 'chatbot-ai-config' : 'support-ai-config'];
  const idPrefix = surface === 'chatbot' ? 'ai-profile' : 'sai-profile';

  const [provider, setProvider] = useState<AiProviderId>('anthropic');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<AiEffort>(DEFAULT_AI_EFFORT);
  const [tone, setTone] = useState<AiSupportTone>(DEFAULT_AI_SUPPORT_TONE);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [removeOpen, setRemoveOpen] = useState(false);
  const aiDefaults = useAiDefaults('personal');
  const surfaceDefaults = aiDefaults?.[surface];

  const { data: config } = useQuery({
    queryKey,
    queryFn: () => api.get<PersonalAiConfig>(endpoint),
  });

  const isLoaded = config != null;
  const stored = {
    provider: isAiProviderId(config?.provider) ? config.provider : 'anthropic',
    model: config?.model ?? '',
    effort: isAiEffort(config?.effort) ? config.effort : DEFAULT_AI_EFFORT,
    tone: isAiSupportTone(config?.tone) ? config.tone : DEFAULT_AI_SUPPORT_TONE,
    systemPrompt: config?.systemPrompt ?? '',
  } as const;

  useEffect(() => {
    if (!isLoaded) return;
    setProvider(stored.provider);
    setApiKey('');
    setModel(stored.model);
    setEffort(stored.effort);
    setTone(stored.tone);
  }, [isLoaded, stored.provider, stored.model, stored.effort, stored.tone]);

  // On its own: Reset to default changes only the prompt, so the load after it leaves the key
  // and the other fields as typed.
  useEffect(() => {
    if (isLoaded) setSystemPrompt(stored.systemPrompt);
  }, [isLoaded, stored.systemPrompt]);

  // The stored key belongs to the provider it was saved for: another provider
  // needs its own key, so the field then says so and Save waits for one.
  const savedForProvider = config?.provider === provider;
  const secret: StoredSecret = {
    value: null,
    configured: config?.apiKeyConfigured === true && savedForProvider,
  };
  const needsNewKey = config?.apiKeyConfigured === true && !savedForProvider;

  const save = useMutation({
    mutationFn: ({ values, key }: { values: PersonalAiValues; key: string }) =>
      api.put(endpoint, {
        provider: values.provider,
        ...secretField('apiKey', secretChange(key, secret, false, '')),
        effort: values.effort,
        ...(values.model.trim() !== '' ? { model: values.model.trim() } : {}),
        // An unchanged built-in prompt is not stored, so later defaults apply.
        ...(values.systemPrompt.trim() !== '' &&
        !isDefaultPrompt(values.systemPrompt, surfaceDefaults)
          ? { systemPrompt: values.systemPrompt }
          : {}),
        ...(surface === 'support' ? { tone: values.tone } : {}),
      }),
    onSuccess: (_result, { key }) => {
      // The reload never returns the key: clear the one that was saved.
      setApiKey((typed) => (typed === key ? '' : typed));
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: AI_STATUS_KEY });
    },
  });

  const remove = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.delete(endpoint),
    onSuccess: () => {
      setRemoveOpen(false);
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: AI_STATUS_KEY });
    },
  });

  const title = surface === 'chatbot' ? t('profile.chatbotAi') : t('profile.supportAi');
  const description =
    surface === 'chatbot' ? t('profile.chatbotAiDescription') : t('profile.supportAiDescription');

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <p className="text-sm text-muted-foreground">{description}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 items-start">
          <FormField id={`${idPrefix}-provider`} label={t('settings.aiProvider')}>
            <AiProviderSelect
              id={`${idPrefix}-provider`}
              value={provider}
              onChange={(v) => {
                if (!isAiProviderId(v)) return;
                // A listed model belongs to the old provider: back to the default.
                if (!isCustomModel(aiDefaults, provider, model)) setModel('');
                setProvider(v);
              }}
            />
          </FormField>
          <FormField id={`${idPrefix}-api-key`} label={t('settings.aiApiKey')}>
            <StoredSecretInput
              id={`${idPrefix}-api-key`}
              canWrite
              value={apiKey}
              onChange={setApiKey}
              secret={secret}
              // The route has no clear for the key alone: Remove configuration does it.
              removable={false}
              removing={false}
              onRemovingChange={() => undefined}
              hint={needsNewKey ? t('profile.aiKeyNeededForProvider') : undefined}
            />
          </FormField>
          <FormField id={`${idPrefix}-model`} label={t('settings.aiModel')}>
            <AiModelField
              key={provider}
              id={`${idPrefix}-model`}
              provider={provider}
              surface={surface}
              defaults={aiDefaults}
              value={model}
              onChange={setModel}
            />
          </FormField>
          <FormField id={`${idPrefix}-effort`} label={t('settings.aiEffort')}>
            <AiEffortSelect
              id={`${idPrefix}-effort`}
              value={effort}
              onChange={(v) => {
                if (isAiEffort(v)) setEffort(v);
              }}
            />
          </FormField>
          {surface === 'support' && (
            <FormField id={`${idPrefix}-tone`} label={t('settings.aiTone')}>
              <AiToneSelect
                id={`${idPrefix}-tone`}
                value={tone}
                onChange={(v) => {
                  if (isAiSupportTone(v)) setTone(v);
                }}
              />
            </FormField>
          )}
        </div>
        <AiSystemPromptField
          id={`${idPrefix}-system-prompt`}
          defaults={surfaceDefaults}
          value={systemPrompt}
          savedValue={config?.systemPrompt ?? ''}
          onChange={setSystemPrompt}
          resetPending={save.isPending}
          onReset={() => {
            // The stored configuration without its prompt: nothing typed goes with it.
            save.mutate({ values: { ...stored, systemPrompt: '' }, key: '' });
          }}
        />
        {save.isError && (
          <SaveError>{getErrorMessage(save.error, t, 'settings.aiSaveFailed')}</SaveError>
        )}
        {save.isSuccess && <SavedMessage>{t('settings.aiSaved')}</SavedMessage>}
        <div className="flex justify-end gap-2">
          {config?.configured === true && (
            <Button
              variant="destructive"
              onClick={() => {
                setRemoveOpen(true);
              }}
            >
              {t('profile.aiRemoveConfig')}
            </Button>
          )}
          <SaveButton
            access="self"
            isPending={save.isPending}
            disabled={apiKey.trim() === '' && !secret.configured}
            onClick={() => {
              save.mutate({ values: { provider, model, effort, tone, systemPrompt }, key: apiKey });
            }}
          />
        </div>
        <ConfirmDialog
          open={removeOpen}
          onOpenChange={setRemoveOpen}
          title={t('profile.aiRemoveConfig')}
          description={t('profile.aiRemoveConfirm')}
          confirmLabel={t('common.delete')}
          variant="destructive"
          isPending={remove.isPending}
          onConfirm={() => {
            remove.mutate();
            return false;
          }}
        />
      </CardContent>
    </Card>
  );
}
