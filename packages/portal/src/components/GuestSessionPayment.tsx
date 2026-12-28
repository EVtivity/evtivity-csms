// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/toast';
import { CancelButton } from '@/components/cancel-button';
import { EmailField } from '@/components/EmailField';
import { api } from '@/lib/api';
import { isEmailAddress } from '@evtivity/lib/email-address';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/utils';

/** What the API says about the card of a guest session. */
export interface GuestPayment {
  heldCents: number;
  chargedCents: number | null;
  state: 'held' | 'settling' | 'charged' | 'released' | 'failed' | 'never_held' | 'hold_may_remain';
  currency: string;
}

/** What happens with the money, in one sentence. The amounts are the API's. */
export function guestPaymentText(payment: GuestPayment, t: TFunction): string {
  const held = formatCents(payment.heldCents, payment.currency);
  const charged = formatCents(payment.chargedCents ?? 0, payment.currency);
  switch (payment.state) {
    case 'held':
      return t('guestSession.payment.held', { held });
    case 'settling':
      return t('guestSession.payment.settling', { held });
    case 'charged':
      return (payment.chargedCents ?? 0) >= payment.heldCents
        ? t('guestSession.payment.chargedAll', { charged })
        : t('guestSession.payment.charged', { held, charged });
    case 'released':
      return t('guestSession.payment.released', { held });
    case 'failed':
      return t('guestSession.payment.failed', { held });
    case 'never_held':
      return t('guest.noMoneyTaken');
    case 'hold_may_remain':
      return t('guest.holdMayRemain');
  }
}

/** Minutes and seconds until the time is up; null once it is. */
export function useTimeLeft(until: string | null | undefined): string | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (until == null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [until]);
  if (until == null) return null;
  const seconds = Math.floor((new Date(until).getTime() - now) / 1000);
  if (!(seconds > 0)) return null;
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Where the receipt goes, with a correction for a mistyped address. */
export function GuestReceiptEmail({
  sessionToken,
  startKey,
  address,
}: {
  sessionToken: string;
  /** The key of the start, only on the device that made it; without it the address is only shown. */
  startKey: string | null;
  /** The stored address, its name part shortened by the API. */
  address: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (saving) return;
    if (!isEmailAddress(email)) {
      setFieldError(t('guest.emailInvalid'));
      return;
    }
    setError('');
    setSaving(true);
    try {
      await api.post(`/v1/portal/guest/receipt-email/${sessionToken}`, {
        startKey,
        email: email.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ['guest-session', sessionToken] });
      toast({ variant: 'success', title: t('guestSession.emailChanged') });
      setEditing(false);
      setEmail('');
    } catch (err: unknown) {
      setError(getErrorMessage(err, t, 'guest.emailInvalid'));
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <p className="text-center text-sm text-muted-foreground" data-testid="guest-receipt-email">
        <span className="wrap-anywhere">{t('guestSession.receiptTo', { email: address })}</span>{' '}
        {startKey != null && (
          <Button
            type="button"
            variant="link"
            size="inline"
            onClick={() => {
              setEditing(true);
            }}
          >
            {t('guestSession.changeEmail')}
          </Button>
        )}
      </p>
    );
  }
  return (
    <form noValidate className="space-y-3" onSubmit={(e) => void save(e)}>
      {error !== '' && <SaveError>{error}</SaveError>}
      <FormField
        id="receipt-email"
        label={t('guest.emailForReceipt')}
        as="custom"
        error={fieldError}
      >
        <EmailField
          id="receipt-email"
          value={email}
          onChange={(value) => {
            setEmail(value);
            setFieldError('');
          }}
        />
      </FormField>
      <div className="flex gap-2">
        <CancelButton
          className="flex-1"
          disabled={saving}
          onClick={() => {
            setEditing(false);
          }}
        />
        <Button type="submit" className="flex-1" disabled={saving || email.trim() === ''}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
