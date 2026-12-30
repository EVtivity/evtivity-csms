// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { SaveButton } from '@/components/save-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { changedFields, useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';
import { api, getApiErrorCode, ApiError } from '@/lib/api';
import { formatNumberUpTo } from '@/lib/formatting';
import { executeRecaptcha, RecaptchaError } from '@/lib/recaptcha';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { SavedMessage } from '@/components/saved-message';
import { getErrorMessage } from '@/lib/error-message';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { parseNumberText } from '@evtivity/lib/number-settings';
import {
  NumberSettingField,
  numberSettingText,
  numberSettingTextError,
} from './NumberSettingField';

const THRESHOLD_KEY = 'security.recaptcha.threshold';
/** The longest key the API takes. */
const KEY_MAX_LENGTH = 255;

/** The form as the fields of the route. */
function recaptchaBody(form: { enabled: boolean; siteKey: string; threshold: string }) {
  return {
    enabled: form.enabled,
    siteKey: form.siteKey.trim(),
    threshold: parseNumberText(form.threshold),
  };
}

interface Props {
  settings: Record<string, unknown> | undefined;
}

export function SecurityRecaptchaSettings({ settings }: Props): React.JSX.Element {
  const canWrite = useHasCompanyWidePermission('settings.security:write');
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const loaded = useMemo(() => {
    const key = settings?.['security.recaptcha.siteKey'];
    return {
      enabled: settings?.['security.recaptcha.enabled'] === true,
      siteKey: typeof key === 'string' ? key : '',
      threshold: numberSettingText(settings, THRESHOLD_KEY),
    };
  }, [settings]);
  // A settings reload replaces the values only while they are unedited.
  const [values, setValues, takeNextLoad, base] = useLoadedValues(loaded);
  const [baseline, setBaseline] = useSavedBaseline(loaded);
  const { enabled, siteKey, threshold } = values;
  const setSiteKey = (siteKey: string): void => {
    setValues((v) => ({ ...v, siteKey }));
  };
  const setThreshold = (threshold: string): void => {
    setValues((v) => ({ ...v, threshold }));
  };
  const [secretKey, setSecretKey] = useState('');

  const [submitted, setSubmitted] = useState(false);

  // The state in effect, not the unsaved toggle: the warning says what protects sign-up now.
  const status = settings?.['recaptchaStatus'];
  const inEffect =
    typeof status === 'string'
      ? status === 'on'
      : settings?.['security.recaptcha.enabled'] === true;

  // The GET never returns the secret (security case 759); the flag says
  // whether one is stored.
  const hasSavedSecret = settings?.['security.recaptcha.secretKeyConfigured'] === true;

  const keyTooLong = (key: string): string | undefined =>
    key.trim().length > KEY_MAX_LENGTH
      ? t('validation.maxLength', { max: KEY_MAX_LENGTH })
      : undefined;
  const siteKeyError =
    enabled && siteKey.trim() === ''
      ? t('errors.RECAPTCHA_SITE_KEY_REQUIRED')
      : keyTooLong(siteKey);
  const secretKeyError =
    enabled && secretKey.trim() === '' && !hasSavedSecret
      ? t('errors.RECAPTCHA_SECRET_REQUIRED')
      : keyTooLong(secretKey);
  const thresholdError = numberSettingTextError(THRESHOLD_KEY, threshold, t);

  const unsaved = JSON.stringify(values) !== JSON.stringify(baseline) || secretKey !== '';

  const mutation = useMutation({
    mutationFn: async ({
      form,
      edited,
    }: {
      form: typeof values;
      /** The edited fields: the API keeps the others. */
      edited: Record<string, unknown>;
    }) => {
      // Wrong keys refuse every sign-in, so this browser proves them before they are saved.
      const checkToken = form.enabled
        ? await executeRecaptcha(form.siteKey, 'settings_check')
        : undefined;
      return api.put<{ success: boolean }>('/v1/security/recaptcha', {
        ...edited,
        ...(checkToken != null ? { checkToken } : {}),
      });
    },
    onSuccess: () => {
      setSecretKey('');
      setSubmitted(false);
      void queryClient.invalidateQueries({ queryKey: ['security-settings'] });
      // The sign-in page reads the keys from the public settings.
      void queryClient.invalidateQueries({ queryKey: ['security-public'] });
    },
  });

  function handleSave(): void {
    setSubmitted(true);
    if (siteKeyError != null || secretKeyError != null || thresholdError != null) {
      mutation.reset();
      return;
    }
    const sent = { ...values, siteKey: siteKey.trim() };
    setValues(sent);
    mutation.mutate(
      {
        form: sent,
        edited: {
          ...changedFields(recaptchaBody(sent), recaptchaBody(base)),
          ...(secretKey.trim() !== '' ? { secretKey: secretKey.trim() } : {}),
        },
      },
      {
        onSuccess: () => {
          takeNextLoad(sent);
          setBaseline(sent);
        },
      },
    );
  }

  function saveErrorText(error: unknown): string {
    if (error instanceof RecaptchaError) {
      return error.reason === 'refused'
        ? t('settings.recaptchaCheckFailed.siteKey', { host: window.location.hostname })
        : t('settings.recaptchaCheckFailed.browser');
    }
    if (error instanceof ApiError && getApiErrorCode(error) === 'RECAPTCHA_CHECK_FAILED') {
      const { details } = error.body as {
        details?: { reason?: string; hostname?: string; score?: number };
      };
      const values = {
        hostname: details?.hostname ?? '',
        score: formatNumberUpTo(details?.score ?? 0, 2),
      };
      switch (details?.reason) {
        case 'unreachable':
          return t('settings.recaptchaCheckFailed.unreachable');
        case 'secret_key':
          return t('settings.recaptchaCheckFailed.secret_key');
        case 'web_address':
          return t('settings.recaptchaCheckFailed.web_address', values);
        case 'score':
          return t('settings.recaptchaCheckFailed.score', values);
        case 'keys':
          return t('settings.recaptchaCheckFailed.keys');
      }
    }
    return getErrorMessage(error, t, 'settings.recaptchaSaveFailed');
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.recaptcha')}</CardTitle>
      </CardHeader>
      <CardContent>
        {settings != null && !inEffect && (
          <Alert variant="warning" className="mb-4" data-testid="recaptcha-off-warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              {status === 'incomplete'
                ? t('settings.recaptchaIncomplete')
                : status === 'disabled_by_environment'
                  ? t('settings.recaptchaDisabledByEnvironment')
                  : t('settings.recaptchaOffWarning')}
            </AlertDescription>
          </Alert>
        )}
        <form
          onChange={() => {
            if (!mutation.isPending) mutation.reset();
          }}
          onSubmit={(e) => {
            e.preventDefault();
            handleSave();
          }}
          noValidate
          className="space-y-4"
        >
          <p className="text-sm text-muted-foreground">{t('settings.recaptchaDescription')}</p>
          <p className="text-sm text-muted-foreground">{t('settings.recaptchaCheckHint')}</p>

          <SettingToggleRow
            label={t('settings.recaptchaEnabled')}
            checked={enabled}
            disabled={!canWrite}
            onCheckedChange={() => {
              setValues((v) => ({ ...v, enabled: !v.enabled }));
            }}
          />

          <FormField
            id="recaptcha-site-key"
            label={t('settings.recaptchaSiteKey')}
            error={submitted ? siteKeyError : undefined}
          >
            <Input
              id="recaptcha-site-key"
              value={siteKey}
              disabled={!canWrite}
              onChange={(e) => {
                setSiteKey(e.target.value);
              }}
            />
          </FormField>

          <FormField
            id="recaptcha-secret-key"
            label={t('settings.recaptchaSecretKey')}
            help={t('settings.recaptchaSecretHint')}
            error={submitted ? secretKeyError : undefined}
          >
            <PasswordInput
              id="recaptcha-secret-key"
              value={secretKey}
              disabled={!canWrite}
              onChange={(e) => {
                setSecretKey(e.target.value);
              }}
              placeholder={hasSavedSecret ? '••••••••' : undefined}
            />
          </FormField>

          <NumberSettingField
            settingKey={THRESHOLD_KEY}
            id="recaptcha-threshold"
            label={t('settings.recaptchaThreshold')}
            help={t('settings.recaptchaThresholdHint')}
            value={threshold}
            onChange={setThreshold}
            submitted={submitted}
            disabled={!canWrite}
          />

          <SaveButton access={canWrite} isPending={mutation.isPending} />
          {canWrite && unsaved && (
            <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
          )}

          {mutation.isSuccess && !unsaved && (
            <SavedMessage>{t('settings.recaptchaSaved')}</SavedMessage>
          )}
          {mutation.isError && <SaveError>{saveErrorText(mutation.error)}</SaveError>}
        </form>
      </CardContent>
    </Card>
  );
}
