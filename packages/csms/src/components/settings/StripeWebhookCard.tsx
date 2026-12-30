// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible } from '@/components/ui/collapsible';
import { useToast } from '@/components/ui/toast';
import { LoadingLogo } from '@/components/loading-logo';
import { api, getApiErrorCode } from '@/lib/api';
import {
  OtherWebhookEndpoints,
  PaymentWebhookSetup,
  WebhookEndpointsTable,
  defaultWebhookUrl,
  useWebhookUrl,
  webhookSetupPath,
  type WebhookEndpoint,
} from './PaymentWebhookSetup';
import { notConfiguredText, providerErrorMessage } from './payment-provider-errors';
import { SectionHeading } from '@/components/ui/section-heading';
import { FieldError } from '@/components/ui/field-error';

export const STRIPE_WEBHOOK_PATH = '/v1/webhooks/payments/stripe';

/** `GET /v1/settings/stripe/webhook`. */
export interface StripeWebhookSetup {
  /** Endpoints at this deployment's webhook URL. */
  endpoints: WebhookEndpoint[];
  /** EVtivity endpoints of other deployments sharing the Stripe account. */
  otherEndpoints?: WebhookEndpoint[];
  platformSecretConfigured: boolean;
  connectSecretConfigured: boolean;
  events: { platform: string[]; connect: string[] };
  apiVersion: string;
}

/**
 * Events the endpoints at this deployment's URL do not send, for example
 * because an earlier release created them. Endpoints are not changed by
 * EVtivity itself: it does not know which one of the account is its own until
 * an operator names the URL.
 */
function missingWebhookEvents({ endpoints, events }: StripeWebhookSetup): string[] {
  return (['platform', 'connect'] as const).flatMap((scope) => {
    const sent = endpoints.filter((e) => e.scope === scope).map((e) => e.enabledEvents);
    if (sent.length === 0 || sent.some((list) => list.includes('*'))) return [];
    return events[scope].filter((event) => !sent.some((list) => list.includes(event)));
  });
}

function SecretState({
  label,
  configured,
}: {
  label: string;
  configured: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 text-sm">
      <span>{label}</span>
      <Badge variant={configured ? 'success' : 'outline'}>
        {configured ? t('settings.secretConfigured') : t('settings.secretNotConfigured')}
      </Badge>
    </div>
  );
}

export function StripeWebhookCard({
  canWrite,
  missingKeys,
}: {
  canWrite: boolean;
  /** The labels of the keys that are not stored; undefined while the settings load. */
  missingKeys: readonly string[] | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const urlState = useWebhookUrl(STRIPE_WEBHOOK_PATH);

  const setup = useQuery({
    queryKey: ['stripe-webhook', urlState.queryUrl],
    queryFn: () =>
      api.get<StripeWebhookSetup>(
        webhookSetupPath('/v1/settings/stripe/webhook', urlState.queryUrl),
      ),
    // Without both keys the API answers 400 PAYMENT_PROVIDER_NOT_CONFIGURED,
    // so the card shows the not-configured state without asking.
    enabled: missingKeys?.length === 0,
    staleTime: 30_000,
    retry: false,
    placeholderData: keepPreviousData,
  });

  const notConfigured =
    (missingKeys != null && missingKeys.length > 0) ||
    getApiErrorCode(setup.error) === 'PAYMENT_PROVIDER_NOT_CONFIGURED';
  const missingEvents = setup.data == null ? [] : missingWebhookEvents(setup.data);
  const listenUrl = defaultWebhookUrl(STRIPE_WEBHOOK_PATH);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.stripeWebhookTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-sm text-muted-foreground">{t('settings.stripeWebhookDescription')}</p>

        <PaymentWebhookSetup<{ endpoints: WebhookEndpoint[] }>
          idPrefix="stripe"
          urlState={urlState}
          path={STRIPE_WEBHOOK_PATH}
          urlLabel={t('settings.stripeWebhookUrl')}
          urlHint={t('settings.stripeWebhookUrlHint')}
          createLabel={t('settings.stripeWebhookCreate')}
          replaceTitle={t('settings.stripeWebhookReplaceTitle')}
          replaceBody={t('settings.stripeWebhookReplaceBody')}
          replaceConfirmLabel={t('settings.webhookReplaceConfirm')}
          canWrite={canWrite}
          create={(body) =>
            api.post<{ endpoints: WebhookEndpoint[] }>('/v1/settings/stripe/webhook', body)
          }
          onCreated={() => {
            toast({ title: t('settings.stripeWebhookCreated'), variant: 'success' });
            void queryClient.invalidateQueries({ queryKey: ['stripe-webhook'] });
            void queryClient.invalidateQueries({ queryKey: ['stripe-settings'] });
          }}
        />

        <div className="space-y-3">
          <SectionHeading title={t('settings.stripeWebhookEndpoints')} />
          {missingKeys === undefined || setup.isLoading ? (
            <LoadingLogo size="inline" />
          ) : notConfigured ? (
            <p className="text-sm text-muted-foreground">
              {notConfiguredText(t, 'settings.stripeWebhookNotConfigured', missingKeys)}
            </p>
          ) : setup.isLoadingError ? (
            <FieldError>
              {t('settings.stripeWebhookLoadFailed')} {providerErrorMessage(setup.error, t)}
            </FieldError>
          ) : setup.data != null ? (
            <>
              <div className="flex flex-wrap gap-4">
                <SecretState
                  label={t('settings.stripeWebhookPlatformSecret')}
                  configured={setup.data.platformSecretConfigured}
                />
                <SecretState
                  label={t('settings.stripeWebhookConnectSecret')}
                  configured={setup.data.connectSecretConfigured}
                />
              </div>
              {missingEvents.length > 0 && (
                <Alert variant="warning">
                  <AlertTriangle />
                  <AlertDescription>
                    {t('settings.stripeWebhookMissingEvents', { events: missingEvents.join(', ') })}
                  </AlertDescription>
                </Alert>
              )}
              <WebhookEndpointsTable
                endpoints={setup.data.endpoints}
                emptyText={t('settings.stripeWebhookNoEndpoints')}
              />
              <OtherWebhookEndpoints endpoints={setup.data.otherEndpoints} />
            </>
          ) : null}
        </div>

        <Collapsible title={t('settings.stripeWebhookManual')}>
          {setup.data != null ? (
            <div className="space-y-3 text-sm" data-testid="stripe-webhook-manual">
              <p className="text-muted-foreground">
                {t('settings.stripeWebhookManualBody', { apiVersion: setup.data.apiVersion })}
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  {t('settings.stripeWebhookManualPlatform', {
                    events: setup.data.events.platform.join(', '),
                  })}
                </li>
                <li>
                  {t('settings.stripeWebhookManualConnect', {
                    events: setup.data.events.connect.join(', '),
                  })}
                </li>
              </ul>
              <p className="text-muted-foreground">{t('settings.stripeWebhookListenHint')}</p>
              <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
                {`stripe listen --forward-to ${listenUrl} --forward-connect-to ${listenUrl}`}
              </pre>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {notConfiguredText(t, 'settings.stripeWebhookNotConfigured', missingKeys ?? [])}
            </p>
          )}
        </Collapsible>
      </CardContent>
    </Card>
  );
}
