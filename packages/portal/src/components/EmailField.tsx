// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field-error';
import { Input } from '@/components/ui/input';
import { suggestEmail } from '@/lib/email-suggestion';

/**
 * The email input of a page whose messages go to a typed address, with a hint for a
 * mistyped well known domain. The hint never blocks: a tap takes it over.
 */
export function EmailField({
  id,
  value,
  onChange,
  error = '',
  required = false,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  required?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const suggestion = suggestEmail(value);
  return (
    <>
      <Input
        id={id}
        type="text"
        inputMode="email"
        value={value}
        required={required}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        autoComplete="email"
        placeholder="you@example.com"
        aria-invalid={error !== '' || undefined}
        aria-describedby={error !== '' ? `${id}-error` : undefined}
        invalid={error !== ''}
      />
      {error !== '' && (
        <FieldError id={`${id}-error`} className="mt-1">
          {error}
        </FieldError>
      )}
      {suggestion != null && (
        <p className="mt-1 text-xs text-muted-foreground" role="status">
          <Button
            type="button"
            variant="link"
            size="inline"
            className="whitespace-normal text-left text-xs wrap-anywhere"
            data-testid="email-suggestion"
            onClick={() => {
              onChange(suggestion);
            }}
          >
            {t('common.emailSuggestion', { email: suggestion })}
          </Button>
        </p>
      )}
    </>
  );
}
