// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  digitsOf,
  formatCardNumber,
  formatExpiry,
  isCardNumber,
  isOpenExpiry,
  type TestCard,
} from './cards';

interface CardFormErrors {
  number?: string;
  expiry?: string;
  cvc?: string;
}

/**
 * What the form holds after a check: `invalid` shows its field errors, `declined`
 * is a card number the test provider does not list, `ok` carries the test card.
 */
export type CardFormResult =
  | { status: 'invalid' }
  | { status: 'declined' }
  | { status: 'ok'; testCard: string };

export interface CardForm {
  number: string;
  expiry: string;
  cvc: string;
  errors: CardFormErrors;
  setNumber: (value: string) => void;
  setExpiry: (value: string) => void;
  setCvc: (value: string) => void;
  check: () => CardFormResult;
}

/**
 * The card form of the test provider. It works like a real one, so a driver can
 * type a real card into it: only a number from the provider's test card list ever
 * leaves this form, and the expiration date and the CVC never do.
 */
export function useCardForm(cards: readonly TestCard[]): CardForm {
  const { t } = useTranslation();
  const [number, setNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvc, setCvc] = useState('');
  const [errors, setErrors] = useState<CardFormErrors>({});

  function check(): CardFormResult {
    const digits = digitsOf(number);
    const next: CardFormErrors = {};
    if (!isCardNumber(digits)) next.number = t('paymentProviders.simulated.cardNumberInvalid');
    if (!isOpenExpiry(expiry)) next.expiry = t('paymentProviders.simulated.expiryInvalid');
    if (cvc.length < 3) next.cvc = t('paymentProviders.simulated.cvcInvalid');
    setErrors(next);
    if (Object.keys(next).length > 0) return { status: 'invalid' };
    if (!cards.some((card) => card.number === digits)) return { status: 'declined' };
    return { status: 'ok', testCard: digits };
  }

  // An edited field is judged again at the next tap, not by its old value.
  function edited(field: keyof CardFormErrors): void {
    setErrors((current) => ({ ...current, [field]: undefined }));
  }

  return {
    number,
    expiry,
    cvc,
    errors,
    setNumber: (value) => {
      setNumber(formatCardNumber(value));
      edited('number');
    },
    setExpiry: (value) => {
      setExpiry(formatExpiry(value));
      edited('expiry');
    },
    setCvc: (value) => {
      setCvc(digitsOf(value).slice(0, 4));
      edited('cvc');
    },
    check,
  };
}

/** Card number, expiration date and CVC. Autofill is off, so no saved real card is offered. */
export function SimulatedCardFields({
  form,
  disabled,
}: {
  form: CardForm;
  disabled: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <FormField
        id="card-number"
        label={t('paymentProviders.simulated.cardNumber')}
        error={form.errors.number}
      >
        <Input
          id="card-number"
          inputMode="numeric"
          autoComplete="off"
          placeholder="1234 1234 1234 1234"
          value={form.number}
          disabled={disabled}
          onChange={(e) => {
            form.setNumber(e.target.value);
          }}
        />
      </FormField>
      <div className="grid grid-cols-2 items-start gap-4">
        <FormField
          id="card-expiry"
          label={t('paymentProviders.simulated.expiry')}
          error={form.errors.expiry}
        >
          <Input
            id="card-expiry"
            inputMode="numeric"
            autoComplete="off"
            placeholder={t('paymentProviders.simulated.expiryPlaceholder')}
            value={form.expiry}
            disabled={disabled}
            onChange={(e) => {
              form.setExpiry(e.target.value);
            }}
          />
        </FormField>
        <FormField
          id="card-cvc"
          label={t('paymentProviders.simulated.cvc')}
          error={form.errors.cvc}
        >
          <Input
            id="card-cvc"
            inputMode="numeric"
            autoComplete="off"
            placeholder="123"
            value={form.cvc}
            disabled={disabled}
            onChange={(e) => {
              form.setCvc(e.target.value);
            }}
          />
        </FormField>
      </div>
    </div>
  );
}
