// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { useFieldLocked } from '@/components/ui/field-lock';
import { PasswordInput } from '@/components/ui/password-input';
import { isHiddenSecret, type StoredSecret } from './stored-secret';
import { InfoNote } from '@/components/ui/info-note';

interface StoredSecretInputProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  secret: StoredSecret;
  /** Remove the hidden stored value on save. */
  removing: boolean;
  /**
   * Offer Remove for a stored value (default true). False where the route
   * keeps the stored value on an empty field and has no clear (the Hubject
   * client secret, the SSO certificate).
   */
  removable?: boolean;
  onRemovingChange: (removing: boolean) => void;
  canWrite: boolean;
  /** Shown when no value is stored. */
  hint?: string | undefined;
  className?: string;
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
}

/**
 * A secret field of a settings card. No settings GET returns a stored secret
 * (security case 759): when a value is stored the field starts empty, says a
 * value is stored, and offers an explicit remove, so saving an empty field
 * never clears it. Typing a value replaces the stored one on save.
 */
export function StoredSecretInput({
  id,
  value,
  onChange,
  secret,
  removing,
  onRemovingChange,
  removable = true,
  canWrite: formCanWrite,
  hint,
  className,
  invalid,
  'aria-describedby': describedBy,
}: StoredSecretInputProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWrite = !useFieldLocked() && formCanWrite;
  const hidden = isHiddenSecret(secret);

  return (
    <>
      <PasswordInput
        id={id}
        value={value}
        disabled={!canWrite || removing}
        autoComplete="off"
        placeholder={hidden && !removing ? t('settings.secretStoredPlaceholder') : undefined}
        className={className}
        invalid={invalid}
        aria-describedby={describedBy}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      {!hidden ? (
        hint != null && <p className="text-xs text-muted-foreground">{hint}</p>
      ) : removing ? (
        <div className="flex flex-wrap items-center gap-2">
          <InfoNote tone="warning">{t('settings.secretRemovePending')}</InfoNote>
          <Button
            type="button"
            variant="link"
            size="inline"
            onClick={() => {
              onRemovingChange(false);
            }}
          >
            {t('settings.secretRemoveUndo')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">{t('settings.secretStoredHint')}</p>
          {canWrite && removable && (
            <Button
              type="button"
              variant="link"
              size="inline"
              onClick={() => {
                onChange('');
                onRemovingChange(true);
              }}
            >
              {t('settings.secretRemove')}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
