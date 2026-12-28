// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isEmailAddress } from '@evtivity/lib/email-address';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Copy } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmailButton } from '@/components/email-button';
import { CreateButton } from '@/components/create-button';
import { RefreshButton } from '@/components/refresh-button';
import { Button } from '@/components/ui/button';
import { copyText } from '@/components/ui/clipboard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { LoadingLogo } from '@/components/loading-logo';
import { api, getApiErrorFieldDetails } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useRoleCeilingAllows } from '@/lib/permission-ceiling';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { providerErrorMessage } from './payment-provider-errors';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

type PayoutState = 'onboarding' | 'action_required' | 'pending' | 'active' | 'disabled';
type CapabilityState = 'active' | 'inactive' | 'pending' | 'unrequested';

/** `GET /v1/sites/:id/payout-account`. */
export interface SitePayoutAccount {
  accountId: string | null;
  status: PayoutState | null;
  details: {
    capabilities: Record<string, CapabilityState>;
    detailsSubmitted: boolean;
    requirementsDue: string[];
    disabledReason: string | null;
  } | null;
  checkedAt: string | null;
  invite: { expiresAt: string; sentTo: string | null; lastUsedAt: string | null } | null;
}

interface PayoutInvite {
  url: string;
  expiresAt: string;
  sentTo: string | null;
}

const STATUS_VARIANT = {
  onboarding: 'info',
  action_required: 'warning',
  pending: 'warning',
  active: 'success',
  disabled: 'destructive',
  unknown: 'outline',
} as const;

const CAPABILITY_VARIANT = {
  active: 'success',
  inactive: 'outline',
  pending: 'warning',
  unrequested: 'outline',
} as const;

export interface SitePayoutAccountCardProps {
  siteId: string;
  /**
   * The site uses its own payment settings; else the company settings apply and the account gets
   * nothing. Undefined while that is not read yet.
   */
  usesOwnSettings: boolean | undefined;
}

/**
 * The site host's Stripe Connect payout account (plan P3.5 Part D3): status
 * as last read from Stripe, account creation, the 7-day onboarding link to
 * copy or email, and a refresh from Stripe.
 */
export function SitePayoutAccountCard({
  siteId,
  usesOwnSettings,
}: SitePayoutAccountCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  // The payout routes use authorizeSiteSettings('payments:write'): the role
  // ceiling must also reach sites:write.
  const canWritePayments = useHasPermission('payments:write');
  const ceilingReachesSites = useRoleCeilingAllows('sites:write');
  const canWrite = canWritePayments && ceilingReachesSites;

  const [createOpen, setCreateOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [contactEmail, setContactEmail] = useState('');
  const [country, setCountry] = useState('');
  const [createSubmitted, setCreateSubmitted] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [manualLink, setManualLink] = useState<string | null>(null);

  const accountKey = ['sites', siteId, 'payout-account'];

  const account = useQuery({
    queryKey: accountKey,
    queryFn: () => api.get<SitePayoutAccount>(`/v1/sites/${siteId}/payout-account`),
    staleTime: 30_000,
  });

  const site = useQuery({
    queryKey: ['sites', siteId],
    queryFn: () => api.get<{ id: string; contactEmail: string | null }>(`/v1/sites/${siteId}`),
    staleTime: 30_000,
  });
  const siteContactEmail =
    site.data?.contactEmail != null && site.data.contactEmail !== ''
      ? site.data.contactEmail
      : null;

  function onAccountChanged(view: SitePayoutAccount): void {
    queryClient.setQueryData(accountKey, view);
    void queryClient.invalidateQueries({ queryKey: ['all-payment-configs'] });
  }

  /** Reads the account again with the settings that hold its id: the card and the field agree. */
  function reloadAccount(): void {
    void queryClient.invalidateQueries({ queryKey: accountKey });
    void queryClient.invalidateQueries({ queryKey: ['all-payment-configs'] });
  }

  function showError(title: string, err: unknown): void {
    toast({ title, description: providerErrorMessage(err, t), variant: 'destructive' });
  }

  const createMutation = useMutation({
    mutationFn: (body: { contactEmail: string; country?: string }) =>
      api.post<SitePayoutAccount>(`/v1/sites/${siteId}/payout-account`, body),
    onSuccess: (view) => {
      onAccountChanged(view);
      setCreateOpen(false);
      toast({ title: t('payments.payoutAccountCreated'), variant: 'success' });
    },
    onError: (err) => {
      const details = getApiErrorFieldDetails(err);
      if (details['country'] != null) {
        setCreateError(t('payments.payoutAccountCountryRequired'));
        return;
      }
      if (details['contactEmail'] != null) {
        setCreateError(t('validation.email'));
        return;
      }
      setCreateOpen(false);
      showError(t('payments.payoutAccountCreateFailed'), err);
      reloadAccount();
    },
  });

  const refreshMutation = useMutation({
    mutationFn: () => api.post<SitePayoutAccount>(`/v1/sites/${siteId}/payout-account/refresh`, {}),
    onSuccess: (view) => {
      onAccountChanged(view);
      toast({ title: t('payments.payoutAccountRefreshed'), variant: 'success' });
    },
    onError: (err) => {
      showError(t('payments.payoutAccountRefreshFailed'), err);
    },
  });

  const copyMutation = useMutation({
    mutationFn: () =>
      api.post<PayoutInvite>(`/v1/sites/${siteId}/payout-account/invite`, { send: 'none' }),
    onSuccess: async (invite) => {
      reloadAccount();
      try {
        await copyText(invite.url);
        setManualLink(null);
        toast({ title: t('payments.payoutAccountLinkCopied'), variant: 'success' });
      } catch (err) {
        // No clipboard access (non-secure origin, or the browser refused a
        // write after the request): show the link to copy by hand.
        console.warn('Copy payout invite link failed, showing it to copy by hand', err);
        setManualLink(invite.url);
      }
    },
    onError: (err) => {
      reloadAccount();
      showError(t('payments.payoutAccountLinkFailed'), err);
    },
  });

  const emailMutation = useMutation({
    mutationFn: () =>
      api.post<PayoutInvite>(`/v1/sites/${siteId}/payout-account/invite`, { send: 'email' }),
    onSuccess: (invite) => {
      setEmailOpen(false);
      reloadAccount();
      toast({
        title: t('payments.payoutAccountEmailSent', { email: invite.sentTo ?? '' }),
        variant: 'success',
      });
    },
    onError: (err) => {
      setEmailOpen(false);
      showError(t('payments.payoutAccountLinkFailed'), err);
    },
  });

  const emailError = !isEmailAddress(contactEmail.trim())
    ? contactEmail.trim() === ''
      ? t('validation.required')
      : t('validation.email')
    : null;
  const countryError =
    country.trim() !== '' && !/^[A-Za-z]{2}$/.test(country.trim())
      ? t('payments.payoutAccountCountryInvalid')
      : null;

  function openCreate(): void {
    setContactEmail(siteContactEmail ?? '');
    setCountry('');
    setCreateSubmitted(false);
    setCreateError(null);
    setCreateOpen(true);
  }

  function submitCreate(): boolean {
    setCreateSubmitted(true);
    setCreateError(null);
    if (emailError != null || countryError != null) return false;
    const body: { contactEmail: string; country?: string } = { contactEmail: contactEmail.trim() };
    if (country.trim() !== '') body.country = country.trim().toUpperCase();
    createMutation.mutate(body);
    return false;
  }

  const view = account.data;
  const stateKey = view?.status ?? 'unknown';
  const requirements = view?.details?.requirementsDue ?? [];

  const emailButton = (
    <EmailButton
      access={canWrite}
      label={t('payments.payoutAccountEmailContact')}
      disabled={siteContactEmail == null}
      onClick={() => {
        // The question names the email address of now, not the one this page read before.
        void site.refetch();
        setEmailOpen(true);
      }}
    />
  );

  return (
    <Card data-testid="site-payout-account">
      <CardHeader>
        <CardTitle className="text-base">{t('payments.payoutAccountTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">{t('payments.payoutAccountDescription')}</p>

        {account.isLoading ? (
          <LoadingLogo size="inline" />
        ) : account.isLoadingError || view == null ? (
          <SaveError>{t('payments.payoutAccountLoadFailed')}</SaveError>
        ) : view.accountId == null ? (
          <div className="space-y-3">
            <p className="text-muted-foreground">{t('payments.payoutAccountNone')}</p>
            {canWrite && (
              <CreateButton
                access={canWrite}
                label={t('payments.payoutAccountCreate')}
                onClick={openCreate}
              />
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {usesOwnSettings === false && (
              <Alert variant="warning">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{t('payments.payoutAccountNotUsedWarning')}</AlertDescription>
              </Alert>
            )}
            {usesOwnSettings === true && view.status !== 'active' && (
              <Alert variant="warning">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{t('payments.payoutAccountNotActiveWarning')}</AlertDescription>
              </Alert>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{view.accountId}</span>
              <Badge variant={usesOwnSettings === false ? 'outline' : STATUS_VARIANT[stateKey]}>
                {t(`payments.payoutAccountStatus.${stateKey}`)}
              </Badge>
              {usesOwnSettings === false && (
                <Badge variant="warning">{t('payments.payoutAccountNotUsed')}</Badge>
              )}
              {view.status === 'action_required' && (
                <span className="text-muted-foreground">
                  {t('payments.payoutAccountRequirementsDue', { count: requirements.length })}
                </span>
              )}
            </div>
            {(usesOwnSettings !== false || stateKey !== 'active') && (
              <p className="text-muted-foreground">
                {t(`payments.payoutAccountStatusHelp.${stateKey}`)}
              </p>
            )}
            {view.status === 'disabled' && view.details?.disabledReason != null && (
              <p className="text-muted-foreground">
                {t('payments.payoutAccountDisabledReason', {
                  reason: view.details.disabledReason,
                })}
              </p>
            )}
            {view.status !== 'active' && requirements.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 font-mono text-xs text-muted-foreground">
                {requirements.map((requirement) => (
                  <li key={requirement}>{requirement}</li>
                ))}
              </ul>
            )}

            {view.details != null && (
              <div className="space-y-1">
                <p className="font-medium">{t('payments.payoutAccountCapabilities')}</p>
                <div className="flex flex-wrap gap-3">
                  {Object.entries(view.details.capabilities).map(([name, state]) => (
                    <span key={name} className="flex items-center gap-1.5">
                      <span className="font-mono text-xs">{name}</span>
                      <Badge variant={CAPABILITY_VARIANT[state]}>
                        {t(`payments.payoutCapability.${state}`)}
                      </Badge>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {view.checkedAt != null && (
              <p className="text-muted-foreground">
                {t('payments.payoutAccountLastChecked', {
                  date: formatDateTime(view.checkedAt, timezone),
                })}
              </p>
            )}

            {view.invite != null && view.status !== 'active' && (
              <div className="space-y-0.5 text-muted-foreground">
                <p>
                  {t('payments.payoutAccountInviteOpen', {
                    date: formatDateTime(view.invite.expiresAt, timezone),
                  })}
                </p>
                {view.invite.sentTo != null && (
                  <p>{t('payments.payoutAccountInviteSentTo', { email: view.invite.sentTo })}</p>
                )}
                {view.invite.lastUsedAt != null && (
                  <p>
                    {t('payments.payoutAccountInviteLastUsed', {
                      date: formatDateTime(view.invite.lastUsedAt, timezone),
                    })}
                  </p>
                )}
              </div>
            )}

            {manualLink != null && (
              <FormField id="payout-onboarding-link" label={t('payments.payoutAccountManualCopy')}>
                <Input
                  id="payout-onboarding-link"
                  readOnly
                  value={manualLink}
                  onFocus={(e) => {
                    e.target.select();
                  }}
                />
              </FormField>
            )}

            {canWrite && (
              <div className="flex flex-wrap gap-2">
                {view.status !== 'active' && (
                  <>
                    <Button
                      variant="outline"
                      disabled={copyMutation.isPending}
                      onClick={() => {
                        copyMutation.mutate();
                      }}
                    >
                      <Copy className="h-4 w-4" />
                      {t('payments.payoutAccountCopyLink')}
                    </Button>
                    {siteContactEmail == null ? (
                      <DisabledWithReason reason={t('payments.payoutAccountNoContactEmail')}>
                        {emailButton}
                      </DisabledWithReason>
                    ) : (
                      emailButton
                    )}
                  </>
                )}
                <RefreshButton
                  label={t('payments.payoutAccountRefresh')}
                  pending={refreshMutation.isPending}
                  onClick={() => {
                    refreshMutation.mutate();
                  }}
                />
              </div>
            )}
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title={t('payments.payoutAccountCreate')}
        description={t('payments.payoutAccountCreateBody')}
        confirmLabel={t('payments.payoutAccountCreate')}
        variant="default"
        isPending={createMutation.isPending}
        onConfirm={submitCreate}
      >
        <div className="space-y-4">
          <FormField
            id="payout-contact-email"
            label={t('payments.payoutAccountContactEmail')}
            help={t('payments.payoutAccountContactEmailHint')}
            error={createSubmitted && emailError != null ? emailError : undefined}
          >
            <Input
              id="payout-contact-email"
              type="email"
              value={contactEmail}
              onChange={(e) => {
                setContactEmail(e.target.value);
                setCreateError(null);
              }}
            />
          </FormField>
          <FormField
            id="payout-country"
            label={t('payments.payoutAccountCountry')}
            help={t('payments.payoutAccountCountryHint')}
            error={createSubmitted && countryError != null ? countryError : undefined}
          >
            <Input
              id="payout-country"
              value={country}
              onChange={(e) => {
                setCountry(e.target.value);
                setCreateError(null);
              }}
            />
          </FormField>
          {createError != null && <FieldError>{createError}</FieldError>}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        title={t('payments.payoutAccountEmailContact')}
        // The email address can be removed while the question is open.
        description={
          siteContactEmail != null
            ? t('payments.payoutAccountEmailBody', { email: siteContactEmail })
            : t('payments.payoutAccountNoContactEmail')
        }
        confirmDisabledReason={
          siteContactEmail == null ? t('payments.payoutAccountNoContactEmail') : null
        }
        confirmLabel={t('payments.payoutAccountEmailSend')}
        variant="default"
        isPending={emailMutation.isPending || site.isFetching}
        onConfirm={() => {
          emailMutation.mutate();
          return false;
        }}
      />
    </Card>
  );
}
