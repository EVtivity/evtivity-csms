// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTab } from '@/hooks/use-tab';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { hostNameError } from '@/components/settings/host-name';
import { SaveButton } from '@/components/save-button';
import { WebhookSigningSecret } from '@/components/settings/WebhookSigningSecret';
import { CopyableId } from '@/components/copyable-id';
import { SendButton } from '@/components/send-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { InfoNote } from '@/components/ui/info-note';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, getApiErrorCode, getApiErrorFieldDetails, type ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { emailPreviewDocument } from '@/lib/email-preview';
import { SavedMessage, StatusMessage } from '@/components/saved-message';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave } from '@/hooks/use-settings-save';
import {
  NumberSettingField,
  numberSettingText,
  numberSettingTextError,
} from './NumberSettingField';
import { StoredSecretInput } from './StoredSecretInput';
import { secretChange, settingSecret, type StoredSecret } from './stored-secret';
import { useMfaStatus } from '@/components/profile/mfa-status';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { SaveError } from '@/components/ui/field-error';
import { FieldLock } from '@/components/ui/field-lock';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';

const DEFAULT_EMAIL_WRAPPER = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<!--[if mso]>
<style type="text/css">
  table { border-collapse: collapse; border-spacing: 0; margin: 0; }
  td, th { font-family: Arial, sans-serif; }
</style>
<![endif]-->
</head>
<body style="margin:0;padding:16px;background-color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border-spacing:0;mso-table-lspace:0pt;mso-table-rspace:0pt;">
    <tr>
      <td align="center" style="padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="max-width:600px;width:100%;border-collapse:collapse;border-spacing:0;background-color:#ffffff;border-radius:8px;overflow:hidden;mso-table-lspace:0pt;mso-table-rspace:0pt;">
          <tr>
            <td align="center" style="background-color:{{#if invoiceAccentColor}}{{invoiceAccentColor}}{{else}}#2563eb{{/if}};padding:24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              {{#if invoiceLogo}}<img src="cid:invoice-logo" alt="" style="display:block;max-height:48px;max-width:200px;margin:0 auto 12px auto;border:0;">{{/if}}
              <h1 style="color:#ffffff;margin:0;font-size:24px;font-weight:700;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{companyName}}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 24px;color:#1a1a1a;font-size:16px;line-height:1.6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              {{{content}}}
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#f9fafb;padding:16px 24px;border-top:1px solid #e5e7eb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              <p style="color:#9ca3af;font-size:12px;margin:0 0 4px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{companyName}}</p>
              <p style="color:#9ca3af;font-size:11px;margin:0 0 4px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{companyStreet}}{{#if companyCity}}, {{companyCity}}{{/if}}{{#if companyState}}, {{companyState}}{{/if}} {{companyZip}}{{#if companyCountry}}, {{companyCountry}}{{/if}}</p>
              <p style="color:#9ca3af;font-size:11px;margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{#if companyContactEmail}}{{companyContactEmail}}{{/if}}{{#if companySupportPhone}} | {{companySupportPhone}}{{/if}}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

interface NotificationValues {
  smtp: { host: string; port: string; username: string; password: string; from: string };
  twilio: { accountSid: string; authToken: string; fromNumber: string };
  webhook: { allowedHosts: string };
  emailLayout: { wrapperTemplate: string };
}

/** Each card's form values as stored (defaults while the settings load). */
const EMAIL_TEST_REASONS = ['connection', 'login', 'address'] as const;

/** Why the test email failed, as far as the API names it (never the text of the mail server). */
function testEmailError(error: unknown, t: TFunction): string {
  if (getApiErrorCode(error) !== 'EMAIL_SEND_FAILED') return getErrorMessage(error, t);
  const { reason } = (error as ApiError).body as { reason?: unknown };
  const known = EMAIL_TEST_REASONS.find((r) => r === reason);
  const failed = t('settings.testFailed');
  return known == null ? failed : `${failed} ${t(`settings.testEmailReason.${known}`)}`;
}

/** Why the test SMS failed, with what Twilio said (its text stays untranslated). */
function testSmsError(error: unknown, t: TFunction): string {
  const message = getErrorMessage(error, t);
  if (getApiErrorCode(error) !== 'SMS_SEND_FAILED') return message;
  const { error: reason } = (error as ApiError).body as { error?: unknown };
  return typeof reason === 'string' && reason !== '' && reason !== message
    ? `${message}: ${reason}`
    : message;
}

function notificationValuesFrom(settings: Record<string, unknown> | undefined): NotificationValues {
  const s = (key: string): string => {
    const v = settings?.[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const hosts = settings?.['notifications.webhookAllowedPrivateHosts'];
  const wrapper = s('email.wrapperTemplate');
  return {
    smtp: {
      host: s('smtp.host'),
      port: numberSettingText(settings, 'smtp.port'),
      username: s('smtp.username'),
      // No GET returns a stored secret (case 759): the field starts empty.
      password: '',
      from: s('smtp.from'),
    },
    twilio: {
      accountSid: s('twilio.accountSid'),
      authToken: '',
      fromNumber: s('twilio.fromNumber'),
    },
    webhook: {
      allowedHosts: Array.isArray(hosts)
        ? hosts.filter((h) => typeof h === 'string').join('\n')
        : '',
    },
    emailLayout: { wrapperTemplate: wrapper !== '' ? wrapper : DEFAULT_EMAIL_WRAPPER },
  };
}

/** The body of `PUT /v1/settings/smtp`. */
export interface SmtpSaveBody {
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  from?: string;
  proof?: FactorProof;
}

type SmtpValues = NotificationValues['smtp'];

/** Saving these values points the mail server at another host or port. */
export function smtpDestinationChanged(values: SmtpValues, stored: SmtpValues): boolean {
  return (
    values.host.trim().toLowerCase() !== stored.host.trim().toLowerCase() ||
    Number(values.port) !== Number(stored.port)
  );
}

/**
 * The save body of the SMTP card: the edited fields. The host and the port are
 * one address and go together, and with a new password, which is for that
 * server only. The GET never returns the stored password
 * (case 759): it goes when typed or removed (`secretChange`), and with a new
 * host or port it always goes, empty when not typed (the server clears a
 * stored password that is not sent with a destination change, case 709).
 * Otherwise the server keeps the stored one, so a password another admin
 * rotated since stays (case 281).
 */
export function smtpSaveBody(
  values: SmtpValues,
  base: SmtpValues,
  stored: SmtpValues,
  proof: FactorProof | null,
  secret: StoredSecret,
  removing: boolean,
): SmtpSaveBody {
  const body: SmtpSaveBody = {
    ...(proof != null ? { proof } : {}),
    ...changedFields(
      { username: values.username, from: values.from.trim() },
      { username: base.username, from: base.from.trim() },
    ),
  };
  const password = secretChange(values.password, secret, removing, base.password);
  if (password !== undefined) body.password = password;
  else if (smtpDestinationChanged(values, stored)) body.password = '';
  if (body.password !== undefined || smtpDestinationChanged(values, base)) {
    body.host = values.host.trim();
    body.port = Number(values.port);
  }
  return body;
}

function lacksEmailContent(error: unknown): boolean {
  return getApiErrorCode(error) === 'EMAIL_LAYOUT_CONTENT_MISSING';
}

interface NotificationSettingsProps {
  settings: Record<string, unknown> | undefined;
}

export function NotificationSettings({ settings }: NotificationSettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const canSendTest = useHasCompanyWidePermission('notifications:write');

  const loaded = useMemo(() => notificationValuesFrom(settings), [settings]);
  const [smtp, setSmtp, takeNextSmtpLoad, smtpTaken] = useLoadedValues(loaded.smtp);
  const [twilio, setTwilio, takeNextTwilioLoad, twilioTaken] = useLoadedValues(loaded.twilio);
  const saveTwilio = useSettingsSave(twilioTaken);
  const [webhook, setWebhook, takeNextWebhookLoad] = useLoadedValues(loaded.webhook);
  const [emailLayout, setEmailLayout, takeNextEmailLayoutLoad] = useLoadedValues(
    loaded.emailLayout,
  );
  const { host: smtpHost, port: smtpPort, username: smtpUsername } = smtp;
  const { password: smtpPassword, from: smtpFrom } = smtp;
  const setSmtpHost = (host: string): void => {
    setSmtp((prev) => ({ ...prev, host }));
  };
  const setSmtpPort = (port: string): void => {
    setSmtp((prev) => ({ ...prev, port }));
  };
  const setSmtpUsername = (username: string): void => {
    setSmtp((prev) => ({ ...prev, username }));
  };
  const setSmtpPassword = (password: string): void => {
    setSmtp((prev) => ({ ...prev, password }));
  };
  const setSmtpFrom = (from: string): void => {
    setSmtp((prev) => ({ ...prev, from }));
  };
  const {
    accountSid: twilioAccountSid,
    authToken: twilioAuthToken,
    fromNumber: twilioFromNumber,
  } = twilio;
  const setTwilioAccountSid = (accountSid: string): void => {
    setTwilio((prev) => ({ ...prev, accountSid }));
  };
  const setTwilioAuthToken = (authToken: string): void => {
    setTwilio((prev) => ({ ...prev, authToken }));
  };
  const smtpSecret = settingSecret(settings, 'smtp.passwordEnc');
  const twilioSecret = settingSecret(settings, 'twilio.authTokenEnc');
  const [smtpRemoving, setSmtpRemoving] = useState(false);
  const [smtpSubmitted, setSmtpSubmitted] = useState(false);
  const [twilioRemoving, setTwilioRemoving] = useState(false);
  const setTwilioFromNumber = (fromNumber: string): void => {
    setTwilio((prev) => ({ ...prev, fromNumber }));
  };
  const webhookAllowedHosts = webhook.allowedHosts;
  const setWebhookAllowedHosts = (allowedHosts: string): void => {
    setWebhook({ allowedHosts });
  };
  const emailWrapperTemplate = emailLayout.wrapperTemplate;
  const setEmailWrapperTemplate = (wrapperTemplate: string): void => {
    setEmailLayout({ wrapperTemplate });
  };

  const [testEmailRecipient, setTestEmailRecipient] = useState('');
  const [testSmsRecipient, setTestSmsRecipient] = useState('');
  // The test email goes to the stored sender address until the user types another.
  const storedFrom = loaded.smtp.from;
  useEffect(() => {
    setTestEmailRecipient((current) => (current === '' ? storedFrom : current));
  }, [storedFrom]);

  const [notificationSubTab, setNotificationSubTab] = useTab('smtp', 'sub');

  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [smtpProof, setSmtpProof] = useState<FactorProof | null>(null);
  const [smtpProofFailure, setSmtpProofFailure] = useState<ProofRejection | null>(null);
  const [smtpProofAsked, setSmtpProofAsked] = useState(false);
  const [smtpProofRound, setSmtpProofRound] = useState(0);
  const smtpNeedsProof = proofKinds.length > 0 && smtpDestinationChanged(smtp, loaded.smtp);

  const testNotificationMutation = useMutation({
    mutationFn: (body: { channel: 'email' | 'sms'; recipient: string }) =>
      api.post<{ success: boolean }>('/v1/notifications/test', body),
  });
  // One test at a time: its result shows on the tab it was sent from.
  const testedChannel = testNotificationMutation.variables?.channel;

  const smtpMutation = useMutation({
    mutationFn: (body: SmtpSaveBody) => api.put('/v1/settings/smtp', body),
    onError: (err: unknown) => {
      setSmtpProofFailure(proofRejection(err));
    },
    onSuccess: () => {
      setSmtpProof(null);
      setSmtpProofAsked(false);
      setSmtpProofFailure(null);
      setSmtpProofRound((n) => n + 1);
      // A result shown from before the save tested the old settings.
      testNotificationMutation.reset();
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      // The multi-factor page shows whether email and SMS are set up.
      void queryClient.invalidateQueries({ queryKey: ['security-settings'] });
    },
  });

  const twilioMutation = useMutation({
    mutationFn: (vals: { accountSid: string; authToken?: string; fromNumber: string }) =>
      saveTwilio(
        {
          'twilio.accountSid': vals.accountSid,
          ...(vals.authToken !== undefined ? { 'twilio.authTokenEnc': vals.authToken } : {}),
          'twilio.fromNumber': vals.fromNumber,
        },
        {
          'twilio.accountSid': twilioTaken.accountSid,
          'twilio.fromNumber': twilioTaken.fromNumber,
        },
      ),
    onSuccess: () => {
      testNotificationMutation.reset();
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      // The multi-factor page shows whether email and SMS are set up.
      void queryClient.invalidateQueries({ queryKey: ['security-settings'] });
    },
  });

  const webhookMutation = useMutation({
    mutationFn: (hosts: string[]) =>
      api.put('/v1/settings/notifications.webhookAllowedPrivateHosts', { value: hosts }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const emailLayoutMutation = useMutation({
    mutationFn: (value: string) => api.put('/v1/settings/email.wrapperTemplate', { value }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const emailLayoutResetMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.delete('/v1/settings/email.wrapperTemplate'),
    onSuccess: () => {
      setEmailWrapperTemplate(DEFAULT_EMAIL_WRAPPER);
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  // Rendered on the server: the dashboard Content Security Policy blocks Handlebars here.
  const debouncedWrapperTemplate = useDebouncedValue(emailWrapperTemplate, 400);
  const preview = useQuery({
    queryKey: ['email-wrapper-preview', debouncedWrapperTemplate],
    queryFn: () =>
      api.post<{ html: string }>('/v1/email-wrapper/preview', {
        wrapperTemplate: debouncedWrapperTemplate,
      }),
    enabled: notificationSubTab === 'emailLayout',
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
  // A layout without the text of the email is refused at its field, before the save.
  // An empty one may be saved: it brings the built-in layout back.
  const previewLacksContent =
    emailWrapperTemplate !== '' &&
    debouncedWrapperTemplate === emailWrapperTemplate &&
    lacksEmailContent(preview.error);
  const layoutLacksContent = previewLacksContent || lacksEmailContent(emailLayoutMutation.error);
  const previewError =
    preview.isLoadingError && !lacksEmailContent(preview.error)
      ? (getApiErrorFieldDetails(preview.error)['wrapperTemplate'] ??
        getErrorMessage(preview.error, t))
      : null;

  return (
    <Tabs value={notificationSubTab} onValueChange={setNotificationSubTab}>
      <TabsList>
        <TabsTrigger value="smtp">{t('settings.smtp')}</TabsTrigger>
        <TabsTrigger value="twilio">{t('settings.twilio')}</TabsTrigger>
        <TabsTrigger value="webhooks">{t('settings.webhooks')}</TabsTrigger>
        <TabsTrigger value="emailLayout">{t('settings.emailLayout')}</TabsTrigger>
      </TabsList>
      <TabsContent value="smtp" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.smtp')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.smtpDescription')}</p>

            <div className="grid gap-4 sm:grid-cols-2 items-start">
              <FormField
                id="smtp-host"
                label={t('settings.smtpHost')}
                error={smtpSubmitted ? hostNameError(smtpHost, t) : undefined}
              >
                <Input
                  id="smtp-host"
                  value={smtpHost}
                  onChange={(e) => {
                    setSmtpHost(e.target.value);
                  }}
                  placeholder="smtp.example.com"
                />
              </FormField>

              <NumberSettingField
                settingKey="smtp.port"
                id="smtp-port"
                label={t('settings.smtpPort')}
                value={smtpPort}
                onChange={setSmtpPort}
                submitted={smtpSubmitted}
                disabled={!canWriteSystem}
              />

              <FormField id="smtp-username" label={t('settings.smtpUsername')}>
                <Input
                  id="smtp-username"
                  value={smtpUsername}
                  onChange={(e) => {
                    setSmtpUsername(e.target.value);
                  }}
                />
              </FormField>

              <FormField id="smtp-password" label={t('settings.smtpPassword')}>
                <StoredSecretInput
                  id="smtp-password"
                  value={smtpPassword}
                  onChange={setSmtpPassword}
                  secret={smtpSecret}
                  removing={smtpRemoving}
                  onRemovingChange={setSmtpRemoving}
                  canWrite={canWriteSystem}
                />
              </FormField>
              {smtpSecret.configured &&
                !smtpRemoving &&
                smtpPassword.trim() === '' &&
                smtpDestinationChanged(smtp, loaded.smtp) && (
                  <InfoNote tone="warning" className="sm:col-span-2">
                    {t('settings.smtpPasswordClearedOnMove')}
                  </InfoNote>
                )}

              <FormField id="smtp-from" label={t('settings.smtpFrom')} className="sm:col-span-2">
                <Input
                  id="smtp-from"
                  value={smtpFrom}
                  onChange={(e) => {
                    setSmtpFrom(e.target.value);
                  }}
                  placeholder="noreply@example.com"
                />
              </FormField>
            </div>

            {smtpNeedsProof && (
              <FactorProofField
                key={`smtp-${String(smtpProofRound)}`}
                idPrefix="smtp-proof"
                kinds={proofKinds}
                codeMethod={mfaStatus?.mfaMethod ?? null}
                description={t('settings.smtpProofHint')}
                onChange={setSmtpProof}
                rejection={smtpProofFailure}
                showMissing={smtpProofAsked}
              />
            )}

            <div className="flex justify-end gap-2">
              <SaveButton
                access={canWriteSystem}
                isPending={smtpMutation.isPending}
                type="button"
                onClick={() => {
                  setSmtpSubmitted(true);
                  if (
                    hostNameError(smtpHost, t) != null ||
                    numberSettingTextError('smtp.port', smtpPort, t) != null
                  ) {
                    smtpMutation.reset();
                    return;
                  }
                  if (smtpNeedsProof && smtpProof == null) {
                    setSmtpProofAsked(true);
                    return;
                  }
                  const sent = smtp;
                  // An untouched password is left out (the stored one stays)
                  // unless the host or port changes.
                  const body = smtpSaveBody(
                    sent,
                    smtpTaken,
                    loaded.smtp,
                    smtpNeedsProof ? smtpProof : null,
                    smtpSecret,
                    smtpRemoving,
                  );
                  smtpMutation.mutate(body, {
                    onSuccess: () => {
                      // The reload never returns the password: clear what was typed.
                      takeNextSmtpLoad({ ...sent, password: '' });
                      setSmtpRemoving(false);
                      setSmtpPassword('');
                    },
                  });
                }}
              />
              <FieldLock locked={!canSendTest}>
                <Input
                  aria-label={t('settings.testRecipientLabel')}
                  value={testEmailRecipient}
                  onChange={(e) => {
                    setTestEmailRecipient(e.target.value);
                  }}
                  placeholder="test@example.com"
                  className="w-64"
                />
              </FieldLock>
              <SendButton
                access={canSendTest}
                variant="outline"
                label={t('settings.testNotification')}
                onClick={() => {
                  testNotificationMutation.mutate({
                    channel: 'email',
                    recipient: testEmailRecipient,
                  });
                }}
                disabled={
                  testNotificationMutation.isPending ||
                  smtpHost === '' ||
                  testEmailRecipient.trim() === ''
                }
              />
            </div>
            {smtpMutation.isSuccess && <SavedMessage>{t('settings.smtpSaved')}</SavedMessage>}
            {smtpMutation.isError && <SaveError error={smtpMutation.error} />}
            {testedChannel === 'email' && testNotificationMutation.isSuccess && (
              <StatusMessage tone="success">{t('settings.testSuccess')}</StatusMessage>
            )}
            {testedChannel === 'email' && testNotificationMutation.isError && (
              <SaveError>{testEmailError(testNotificationMutation.error, t)}</SaveError>
            )}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="twilio" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.twilio')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.twilioDescription')}</p>

            <div className="grid gap-4 sm:grid-cols-2 items-start">
              <FormField id="twilio-sid" label={t('settings.twilioAccountSid')}>
                <Input
                  id="twilio-sid"
                  value={twilioAccountSid}
                  onChange={(e) => {
                    setTwilioAccountSid(e.target.value);
                  }}
                />
              </FormField>

              <FormField id="twilio-token" label={t('settings.twilioAuthToken')}>
                <StoredSecretInput
                  id="twilio-token"
                  value={twilioAuthToken}
                  onChange={setTwilioAuthToken}
                  secret={twilioSecret}
                  removing={twilioRemoving}
                  onRemovingChange={setTwilioRemoving}
                  canWrite={canWriteSystem}
                />
              </FormField>

              <FormField
                id="twilio-from"
                label={t('settings.twilioFromNumber')}
                className="sm:col-span-2"
              >
                <Input
                  id="twilio-from"
                  value={twilioFromNumber}
                  onChange={(e) => {
                    setTwilioFromNumber(e.target.value);
                  }}
                  placeholder="+15551234567"
                />
              </FormField>
            </div>

            <div className="flex justify-end gap-2">
              <SaveButton
                access={canWriteSystem}
                isPending={twilioMutation.isPending}
                type="button"
                onClick={() => {
                  const sent = twilio;
                  const authToken = secretChange(
                    sent.authToken,
                    twilioSecret,
                    twilioRemoving,
                    twilioTaken.authToken,
                  );
                  twilioMutation.mutate(
                    {
                      accountSid: sent.accountSid,
                      fromNumber: sent.fromNumber,
                      ...(authToken !== undefined ? { authToken } : {}),
                    },
                    {
                      onSuccess: () => {
                        // The reload never returns the token: clear what was typed.
                        takeNextTwilioLoad({ ...sent, authToken: '' });
                        setTwilioRemoving(false);
                        setTwilioAuthToken('');
                      },
                    },
                  );
                }}
              />
              <FieldLock locked={!canSendTest}>
                <Input
                  aria-label={t('settings.testRecipientLabel')}
                  value={testSmsRecipient}
                  onChange={(e) => {
                    setTestSmsRecipient(e.target.value);
                  }}
                  placeholder="+15551234567"
                  className="w-64"
                />
              </FieldLock>
              <SendButton
                access={canSendTest}
                variant="outline"
                label={t('settings.testNotification')}
                onClick={() => {
                  testNotificationMutation.mutate({
                    channel: 'sms',
                    recipient: testSmsRecipient,
                  });
                }}
                disabled={
                  testNotificationMutation.isPending ||
                  twilioAccountSid === '' ||
                  testSmsRecipient.trim() === ''
                }
              />
            </div>
            {twilioMutation.isSuccess && <SavedMessage>{t('settings.twilioSaved')}</SavedMessage>}
            {twilioMutation.isError && <SaveError error={twilioMutation.error} />}
            {testedChannel === 'sms' && testNotificationMutation.isSuccess && (
              <StatusMessage tone="success">{t('settings.testSuccess')}</StatusMessage>
            )}
            {testedChannel === 'sms' && testNotificationMutation.isError && (
              <SaveError>{testSmsError(testNotificationMutation.error, t)}</SaveError>
            )}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="webhooks" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.webhooks')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.webhooksDescription')}</p>
            <FormField
              id="webhook-allowed-hosts"
              label={t('settings.webhookAllowedPrivateHosts')}
              help={t('settings.webhookAllowedPrivateHostsHint')}
            >
              <Textarea
                id="webhook-allowed-hosts"
                rows={3}
                value={webhookAllowedHosts}
                onChange={(e) => {
                  setWebhookAllowedHosts(e.target.value);
                }}
                placeholder="automation.internal.example"
              />
            </FormField>
            <div className="flex justify-end gap-2">
              <SaveButton
                access={canWriteSystem}
                isPending={webhookMutation.isPending}
                type="button"
                onClick={() => {
                  const sent = webhook;
                  webhookMutation.mutate(
                    webhookAllowedHosts
                      .split(/[\s,]+/)
                      .map((h) => h.trim())
                      .filter((h) => h !== ''),
                    {
                      onSuccess: () => {
                        takeNextWebhookLoad(sent);
                      },
                    },
                  );
                }}
              />
            </div>
            {webhookMutation.isSuccess && (
              <SavedMessage>{t('settings.webhooksSaved')}</SavedMessage>
            )}
            {webhookMutation.isError && (
              <SaveError>
                {t('settings.webhooksSaveFailed')} {getErrorMessage(webhookMutation.error, t)}
              </SaveError>
            )}
            <WebhookSigningSecret />
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="emailLayout" className="mt-4">
        <Card>
          <CardHeader>
            <CardTitle>{t('settings.emailLayout')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{t('settings.emailLayoutDescription')}</p>
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">
                {t('settings.emailLayoutVariables')}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'companyName',
                  'companyContactEmail',
                  'companySupportEmail',
                  'companySupportPhone',
                  'companyStreet',
                  'companyCity',
                  'companyState',
                  'companyZip',
                  'companyCountry',
                  'companyCurrency',
                ].map((v) => (
                  <CopyableId
                    key={v}
                    id={`{{${v}}}`}
                    className="rounded-sm bg-muted px-1.5 py-0.5 hover:bg-muted/70"
                  />
                ))}
              </div>
            </div>

            <div className="grid gap-4 lg:grid-cols-2 items-start">
              <div className="space-y-3">
                <FormField
                  id="email-wrapper-template"
                  label="HTML Template"
                  error={layoutLacksContent && t('errors.EMAIL_LAYOUT_CONTENT_MISSING')}
                >
                  <Textarea
                    id="email-wrapper-template"
                    className="h-[500px] font-mono"
                    value={emailWrapperTemplate}
                    onChange={(e) => {
                      setEmailWrapperTemplate(e.target.value);
                      if (emailLayoutMutation.isError) emailLayoutMutation.reset();
                    }}
                    spellCheck={false}
                  />
                </FormField>
                <div className="flex justify-end gap-2">
                  <SaveButton
                    access={canWriteSystem}
                    isPending={emailLayoutMutation.isPending}
                    type="button"
                    onClick={() => {
                      if (previewLacksContent) return;
                      const sent = emailLayout;
                      emailLayoutMutation.mutate(sent.wrapperTemplate, {
                        onSuccess: () => {
                          takeNextEmailLayoutLoad(sent);
                        },
                      });
                    }}
                  />
                  {canWriteSystem && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        emailLayoutResetMutation.mutate();
                      }}
                      disabled={emailLayoutResetMutation.isPending}
                    >
                      {t('settings.emailLayoutResetToDefault')}
                    </Button>
                  )}
                </div>
                {emailLayoutMutation.isSuccess && (
                  <SavedMessage>{t('settings.emailLayoutSaved')}</SavedMessage>
                )}
                {emailLayoutMutation.isError && !lacksEmailContent(emailLayoutMutation.error) && (
                  <SaveError error={emailLayoutMutation.error} />
                )}
                {emailLayoutResetMutation.isSuccess && (
                  <StatusMessage tone="success">{t('settings.emailLayoutReset')}</StatusMessage>
                )}
              </div>

              <FormField
                id="email-layout-preview"
                as="group"
                label={t('settings.emailLayoutPreview')}
                error={
                  previewError != null ? (
                    <>
                      {t('settings.emailLayoutInvalid')} {previewError}
                    </>
                  ) : undefined
                }
              >
                <div className="overflow-hidden rounded-md border">
                  <iframe
                    title={t('settings.emailLayoutPreviewFrame')}
                    srcDoc={emailPreviewDocument(preview.data?.html ?? '')}
                    className="h-[500px] w-full"
                    sandbox=""
                  />
                </div>
              </FormField>
            </div>
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
}
