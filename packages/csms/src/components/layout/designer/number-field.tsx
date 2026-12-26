// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one number field of the designer: every size, turn, distance and count
// typed on the canvas opens it. It takes the decimal separator of every
// language, shows the allowed range below, and keeps the field open with the
// range in red when a value does not fit (a value is refused, never cut).

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { FieldHint } from '@/components/ui/field-error';
import { Label } from '@/components/ui/label';
import { resolveLocale } from '@evtivity/lib/number';
import { cn } from '@/lib/utils';
import { readNumber, type NumberRange } from './number-range';

/** A number as it can be typed: the decimal separator of the language, no thousands separators. */
function shownNumber(value: number, language: string): string {
  return new Intl.NumberFormat(resolveLocale(language), {
    useGrouping: false,
    maximumFractionDigits: 2,
  }).format(value);
}

export function NumberField({
  name,
  value,
  range,
  unit = '',
  className,
  refusalOf,
  onApply,
  onClose,
}: {
  name: string;
  value: number;
  range: NumberRange;
  /** The unit shown behind the range ("m"), or empty. */
  unit?: string;
  /** Layout classes of the input (its width). */
  className?: string;
  /** Why a value inside the range is still refused, or null. */
  refusalOf?: (value: number) => string | null;
  onApply: (value: number) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [text, setText] = useState(shownNumber(value, i18n.language));
  const [opened] = useState(text);
  const [refused, setRefused] = useState<string | null>(null);
  const shown = {
    min: shownNumber(range.min, i18n.language),
    max: `${shownNumber(range.max, i18n.language)}${unit === '' ? '' : ` ${unit}`}`,
  };
  const hint =
    range.whole === true
      ? t('layoutDesigner.siteLayout.range', shown)
      : t('layoutDesigner.numberRange', shown);
  return (
    <form
      noValidate
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        // Nothing typed: the value keeps the digits the field does not show.
        if (text === opened) {
          onClose();
          return;
        }
        const typed = readNumber(text, range);
        if (!typed.ok) {
          setRefused(typed.why === 'unclear' ? t('layoutDesigner.numberUnclear') : hint);
          return;
        }
        const why = refusalOf?.(typed.value) ?? null;
        if (why != null) {
          setRefused(why);
          return;
        }
        onClose();
        if (typed.value !== value) onApply(typed.value);
      }}
    >
      <Label htmlFor={id} className="sr-only">
        {name}
      </Label>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        autoFocus
        className={cn('bg-card', className)}
        aria-invalid={refused != null}
        aria-describedby={`${id}-hint`}
        value={text}
        onFocus={(e) => {
          e.target.select();
        }}
        onChange={(e) => {
          setText(e.target.value);
          setRefused(null);
        }}
        onBlur={onClose}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <div
        role="status"
        className="pointer-events-none absolute top-full left-1/2 z-10 mt-1 w-48 -translate-x-1/2 rounded-md border bg-card px-2 py-1 text-center shadow-md"
      >
        <FieldHint id={`${id}-hint`} invalid={refused != null}>
          {refused ?? hint}
        </FieldHint>
      </div>
    </form>
  );
}
