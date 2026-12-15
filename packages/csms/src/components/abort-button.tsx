// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OctagonX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface AbortButtonProps {
  access: WriteAccess;
  onClick: () => void;
  label?: string;
  disabled?: boolean;
}

export function AbortButton({
  access,
  onClick,
  label,
  disabled,
}: AbortButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  const { t } = useTranslation();
  if (!allowed) return null;
  return (
    <Button
      variant="destructive"
      className="gap-1.5"
      type="button"
      onClick={onClick}
      disabled={disabled}
    >
      <OctagonX className="h-4 w-4" />
      {label ?? t('common.abort')}
    </Button>
  );
}
