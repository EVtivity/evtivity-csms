// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface CancelButtonProps {
  onClick: () => void;
  /** Defaults to `common.cancel`. */
  label?: string | undefined;
  disabled?: boolean;
  /** `sm` for a table row action beside other `sm` buttons. */
  size?: 'default' | 'sm';
  /** Layout classes only (width, order), never size or colors. */
  className?: string | undefined;
}

/**
 * Closes a form or dialog without saving (or starts a cancel from a row): outline
 * with an X icon. The portal holds the same button.
 */
export function CancelButton({
  onClick,
  label,
  disabled,
  size,
  className,
}: CancelButtonProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Button
      variant="outline"
      size={size}
      className={cn('gap-1.5', className)}
      type="button"
      disabled={disabled}
      onClick={onClick}
    >
      <X className="h-4 w-4" aria-hidden="true" />
      {label ?? t('common.cancel')}
    </Button>
  );
}
