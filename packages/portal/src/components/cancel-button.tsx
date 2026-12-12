// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

interface CancelButtonProps {
  onClick: () => void;
  /** Defaults to `common.cancel`; a dialog that confirms a cancel names the other way ("Keep"). */
  label?: string | undefined;
  disabled?: boolean;
  /** Layout classes only (width, order), never size or colors. */
  className?: string;
}

/**
 * Closes a form or dialog without saving: outline with an X icon. The CSMS holds
 * the same button. `gap-2` spaces the icon, the portal Button has no gap of its own.
 */
export function CancelButton({
  onClick,
  label,
  disabled,
  className,
}: CancelButtonProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="outline"
      className={className != null ? `gap-2 ${className}` : 'gap-2'}
      disabled={disabled}
      onClick={onClick}
    >
      <X className="h-4 w-4" aria-hidden="true" />
      {label ?? t('common.cancel')}
    </Button>
  );
}
