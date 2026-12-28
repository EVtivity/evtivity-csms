// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Elements, CardElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/error-message';
import type { CardSetupProps } from '../types';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { cardElementOptions, getStripe, stringField } from './load';
import { CancelButton } from '@/components/cancel-button';
import { FieldError, SaveError } from '@/components/ui/field-error';

function CardSetupForm({
  clientSecret,
  submit,
  onSaved,
  onCancel,
}: Omit<CardSetupProps, 'session' | 'submitDetails'> & {
  clientSecret: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const stripe = useStripe();
  const elements = useElements();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (stripe == null || elements == null || loading) return;
    const cardElement = elements.getElement(CardElement);
    if (cardElement == null) return;

    setError('');
    setLoading(true);
    try {
      // Stripe runs 3DS inside confirmCardSetup, so the saved method needs no further action.
      const { setupIntent, error: stripeError } = await stripe.confirmCardSetup(clientSecret, {
        payment_method: { card: cardElement },
      });
      if (stripeError != null) {
        setError(stripeError.message ?? t('payments.cardSetupFailed'));
        return;
      }
      const pm = setupIntent.payment_method;
      if (pm == null) {
        setError(t('payments.cardSetupFailed'));
        return;
      }
      const paymentMethodId = typeof pm === 'string' ? pm : pm.id;
      const result = await submit({ paymentMethodId });
      if (result.status === 'saved') {
        onSaved();
        return;
      }
      setError(t('payments.cardSetupFailed'));
    } catch (err: unknown) {
      setError(getErrorMessage(err, t, 'payments.failedSave'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form noValidate onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      {error !== '' && <SaveError>{error}</SaveError>}
      <div className="rounded-lg border border-input p-3">
        <CardElement options={cardElementOptions()} />
      </div>
      <div className="flex gap-2">
        <Button type="submit" className="relative flex-1" disabled={stripe == null || loading}>
          <ButtonPendingLabel pending={loading}>{t('payments.saveCard')}</ButtonPendingLabel>
        </Button>
        <CancelButton onClick={onCancel} disabled={loading} />
      </div>
    </form>
  );
}

export function StripeCardSetup({
  session,
  submit,
  onSaved,
  onCancel,
}: CardSetupProps): React.JSX.Element {
  const { t } = useTranslation();
  const publishableKey = stringField(session, 'publishableKey');
  const clientSecret = stringField(session, 'clientSecret');

  // The API validates both before answering; a broken session must not mount a blank form.
  if (publishableKey == null || clientSecret == null) {
    return <FieldError>{t('payments.cardSetupFailed')}</FieldError>;
  }

  return (
    <Elements stripe={getStripe(publishableKey)}>
      <CardSetupForm
        clientSecret={clientSecret}
        submit={submit}
        onSaved={onSaved}
        onCancel={onCancel}
      />
    </Elements>
  );
}
