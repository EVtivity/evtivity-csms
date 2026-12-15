// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface ResetButtonProps {
  access: WriteAccess;
  /** Defaults to button, so the button never submits a form it sits in. */
  type?: 'button' | 'submit';
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}

export function ResetButton({
  access,
  onClick,
  disabled,
  label,
  type = 'button',
}: ResetButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  const { t } = useTranslation();

  if (!allowed) return null;
  return (
    <Button type={type} variant="outline" onClick={onClick} disabled={disabled} className="gap-1.5">
      <RotateCcw className="h-4 w-4" />
      {label ?? t('common.reset')}
    </Button>
  );
}
