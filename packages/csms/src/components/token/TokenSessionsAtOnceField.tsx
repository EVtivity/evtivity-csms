// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SESSIONS_AT_ONCE_MAX, isSessionsAtOnceValue } from '@evtivity/lib/sessions-at-once';

interface Props {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** The company setting the card follows while the field is empty, when known. */
  companyValue?: number | undefined;
  error?: string | undefined;
}

/**
 * The value an empty field stands for (null: the company setting), or
 * undefined when the text is not a whole number from 1 to 100.
 */
export function parseSessionsAtOnceInput(value: string): number | null | undefined {
  if (value.trim() === '') return null;
  const n = Number(value);
  return isSessionsAtOnceValue(n) ? n : undefined;
}

/** The card's own Sessions at Once value; empty follows the company setting. */
export function TokenSessionsAtOnceField({
  id,
  value,
  onChange,
  companyValue,
  error,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const helpId = `${id}-help`;
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="leading-6">
        {t('tokens.sessionsAtOnce')}
      </Label>
      <Input
        id={id}
        type="number"
        min={1}
        max={SESSIONS_AT_ONCE_MAX}
        step={1}
        value={value}
        aria-invalid={error != null}
        aria-describedby={helpId}
        className={error != null ? 'border-destructive' : ''}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      <p id={helpId} className="text-sm text-muted-foreground">
        {companyValue != null
          ? t('tokens.sessionsAtOnceHintWithCompany', { count: companyValue })
          : t('tokens.sessionsAtOnceHint')}
      </p>
      {error != null && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
