// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface SaveButtonProps {
  access: WriteAccess;
  isPending: boolean;
  type?: 'button' | 'submit';
  onClick?: () => void;
  disabled?: boolean;
  label?: string;
  /** `default` (the brand blue) unless another action is the area's main one, then `outline`. */
  variant?: 'default' | 'outline';
}

export function SaveButton({
  access,
  isPending,
  type = 'submit',
  onClick,
  disabled,
  label,
  variant = 'default',
}: SaveButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  const { t } = useTranslation();
  const [showSpinner, setShowSpinner] = useState(false);

  useEffect(() => {
    if (isPending) {
      setShowSpinner(true);
      return undefined;
    }
    if (showSpinner) {
      const timer = setTimeout(() => {
        setShowSpinner(false);
      }, 500);
      return () => {
        clearTimeout(timer);
      };
    }
    return undefined;
  }, [isPending, showSpinner]);

  const spinning = isPending || showSpinner;

  if (!allowed) return null;
  return (
    <Button
      type={type}
      variant={variant}
      onClick={onClick}
      // Beside the caller's own reason, never instead of it: a second press would save twice.
      disabled={disabled === true || spinning}
      className="relative gap-1.5"
    >
      <ButtonPendingLabel pending={spinning}>
        <span className="inline-flex items-center gap-1.5">
          <Save className="h-4 w-4" />
          {label ?? t('common.save')}
        </span>
      </ButtonPendingLabel>
    </Button>
  );
}
