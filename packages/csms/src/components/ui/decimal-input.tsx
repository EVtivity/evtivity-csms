// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { forwardRef, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FieldError } from '@/components/ui/field-error';
import { FieldMessageContext } from '@/components/ui/field-message';
import { Input, type InputProps } from '@/components/ui/input';
import { formatNumber, getDecimalSeparator } from '@/lib/formatting';
import { readTypedDecimal, UNREADABLE_NUMBER } from '@/lib/typed-decimal';

export interface DecimalInputProps extends Omit<
  InputProps,
  'type' | 'value' | 'defaultValue' | 'onChange' | 'inputMode' | 'min' | 'max' | 'step'
> {
  /** Canonical value with "." as decimal separator, or '' when empty. */
  value: string;
  /**
   * Called with the canonical value ("." as decimal separator), '' when cleared, or
   * `UNREADABLE_NUMBER` while the text is not a clear number: `Number` gives NaN and
   * `parseMajorInputToCents` null, so the caller's check refuses it. The field says why.
   */
  onChange: (value: string) => void;
  allowNegative?: boolean;
  /** The most fraction digits; more are refused with a message, never cut. */
  decimalScale?: number;
  /** False for numbers nobody writes in groups of three (coordinates). */
  grouping?: boolean;
}

/**
 * Text input for amounts and other decimal numbers. It takes them as people write them in
 * their language ("1,234.50", "1.234,50", "1 234,50", `readTypedDecimal`), keeps the text
 * as typed and exchanges canonical "." strings with the caller. A text that is not clear,
 * negative or finer than allowed is refused with a message under the field, never changed.
 */
export const DecimalInput = forwardRef<HTMLInputElement, DecimalInputProps>(function DecimalInput(
  {
    value,
    onChange,
    allowNegative = false,
    decimalScale,
    grouping = true,
    placeholder,
    invalid,
    onFocus,
    onBlur,
    ...rest
  },
  ref,
) {
  const { t, i18n } = useTranslation();
  const setRowMessage = useContext(FieldMessageContext);
  const separator = getDecimalSeparator(i18n.language);
  const [typed, setTyped] = useState<{ text: string; reported: string; language: string } | null>(
    null,
  );
  const [focused, setFocused] = useState(false);

  // The typed text stays while the value is the one it gave; another value from outside replaces it.
  const own =
    typed != null && typed.reported === value && typed.language === i18n.language ? typed : null;
  const text =
    own?.text ?? (value === UNREADABLE_NUMBER ? '' : value.trim().replace('.', separator));
  const { problem } =
    own == null
      ? { problem: undefined }
      : readTypedDecimal(text, { language: i18n.language, allowNegative, decimalScale, grouping });

  const message =
    problem == null || (focused && invalid !== true)
      ? null
      : problem === 'negative'
        ? t('validation.numberNegative')
        : problem === 'decimals'
          ? t('validation.numberDecimals', { count: decimalScale ?? 0 })
          : t('validation.numberUnclear', {
              // Without groups the number is a coordinate.
              example: grouping ? formatNumber(1234.5, decimalScale ?? 1) : `48${separator}137154`,
            });
  useEffect(() => {
    if (setRowMessage == null) return;
    setRowMessage(message);
    return () => {
      setRowMessage(null);
    };
  }, [setRowMessage, message]);

  const input = (
    <Input
      {...rest}
      ref={ref}
      type="text"
      inputMode="decimal"
      value={text}
      invalid={invalid === true || message != null}
      placeholder={placeholder?.replace(/(\d)\.(\d)/g, `$1${separator}$2`)}
      onChange={(e) => {
        const next = e.target.value;
        const read = readTypedDecimal(next, {
          language: i18n.language,
          allowNegative,
          decimalScale,
          grouping,
        });
        const reported = read.value ?? UNREADABLE_NUMBER;
        setTyped({ text: next, reported, language: i18n.language });
        onChange(reported);
      }}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
    />
  );
  if (setRowMessage != null || message == null) return input;
  return (
    <>
      {input}
      <FieldError>{message}</FieldError>
    </>
  );
});
