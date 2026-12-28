// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatPhoneAsTyped, formatPhoneForField, phoneForCountry } from '@evtivity/lib/phone';
import { api } from '@/lib/api';

/** The company country (Settings > Company) from the public branding settings, else null. */
export function useCompanyCountry(): string | null {
  const { data } = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<Record<string, string>>('/v1/portal/branding'),
  });
  const country = data?.['country'];
  return country == null || country === '' ? null : country;
}

export interface PhoneInput {
  /** The field text, grouped the way the company country writes numbers. */
  value: string;
  onChange: (text: string) => void;
  onBlur: () => void;
  /** The number to send: E.164, '' for none, the text itself when it is not a valid number. */
  toSend: string;
  /** True when the field holds text that is not a valid phone number. */
  invalid: boolean;
  /** True when the field holds another number than the stored one. */
  edited: boolean;
}

/**
 * A driver's phone field: formatted as typed for the company country (a
 * national number gets its country code when the field is left), sent in
 * E.164. Deleting keeps the text as it is, so a grouping character never
 * blocks a backspace. A number nobody edited follows the stored one.
 */
export function usePhoneInput(initial: string | null | undefined): PhoneInput {
  const country = useCompanyCountry();
  const stored = initial ?? '';
  // The typed text, with the stored number it was typed over.
  const [typed, setTyped] = useState<{ text: string; over: string } | null>(null);
  const numberIn = (text: string): string => phoneForCountry(text, country) ?? text.trim();
  const shown = (number: string): string =>
    number === '' ? '' : formatPhoneForField(number, country);
  if (typed != null && typed.over !== stored) {
    // Another number was stored: only a number the driver changed stays, until it is the stored one.
    const number = numberIn(typed.text);
    if (number === numberIn(shown(typed.over)) || number === numberIn(shown(stored))) {
      setTyped(null);
    }
  }
  const value = typed?.text ?? shown(stored);
  const e164 = phoneForCountry(value, country);
  const toSend = numberIn(value);
  return {
    value,
    onChange: (next) => {
      setTyped({
        text: next.length > value.length ? formatPhoneAsTyped(next, country) : next,
        over: typed?.over ?? stored,
      });
    },
    onBlur: () => {
      if (typed != null) setTyped({ ...typed, text: formatPhoneForField(value, country) });
    },
    toSend,
    invalid: value.trim() !== '' && e164 == null,
    edited: toSend !== numberIn(shown(stored)),
  };
}
