// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
}

/**
 * A driver's phone field: formatted as typed for the company country (a
 * national number gets its country code when the field is left), sent in
 * E.164. Deleting keeps the text as it is, so a grouping character never
 * blocks a backspace.
 */
export function usePhoneInput(initial: string | null | undefined): PhoneInput {
  const country = useCompanyCountry();
  const [text, setText] = useState<string | null>(null);
  const value =
    text ?? (initial == null || initial === '' ? '' : formatPhoneForField(initial, country));
  const e164 = phoneForCountry(value, country);
  const blank = value.trim() === '';
  return {
    value,
    onChange: (next) => {
      setText(next.length > value.length ? formatPhoneAsTyped(next, country) : next);
    },
    onBlur: () => {
      setText(formatPhoneForField(value, country));
    },
    toSend: blank ? '' : (e164 ?? value.trim()),
    invalid: !blank && e164 == null,
  };
}
