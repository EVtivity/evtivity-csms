// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import * as React from 'react';
import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useFieldDisabled } from '@/components/ui/field-lock';
import { FieldLabelContext } from '@/components/ui/field-message';
import { cn } from '@/lib/utils';

export interface PasswordInputProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type'
> {
  /** Marks the control invalid: `aria-invalid` and the destructive border. */
  invalid?: boolean | undefined;
}

const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ className, invalid, ...props }, ref) => {
    const { t } = useTranslation();
    const disabled = useFieldDisabled(props.disabled);
    const [visible, setVisible] = useState(false);
    // Named after its field, as a form can have several passwords.
    const label = React.useContext(FieldLabelContext);
    const action = visible ? t('auth.hidePassword') : t('auth.showPassword');

    return (
      <div className="relative">
        <input
          type={visible ? 'text' : 'password'}
          className={cn(
            'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 pr-10 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
            invalid === true && 'border-destructive',
            className,
          )}
          ref={ref}
          {...props}
          disabled={disabled}
          aria-invalid={invalid === true ? true : props['aria-invalid']}
        />
        <button
          type="button"
          aria-label={label != null ? `${action}: ${label}` : action}
          aria-pressed={visible}
          className="absolute right-0 top-0 flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            setVisible((v) => !v);
          }}
        >
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
    );
  },
);
PasswordInput.displayName = 'PasswordInput';

export { PasswordInput };
