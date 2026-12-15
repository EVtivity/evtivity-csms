// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { SquarePen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWriteAllowed, type WriteAccess } from '@/lib/write-access';

interface EditButtonProps {
  access: WriteAccess;
  label: string;
  onClick: () => void;
  /** `header` in a detail page header, next to the Prev and Next buttons. */
  size?: 'default' | 'header';
}

/**
 * An action button, never a submit: inside a form (such as the Edit Avatar
 * button of an edit form) a default submit button would also submit the form.
 */
export function EditButton({
  access,
  label,
  onClick,
  size,
}: EditButtonProps): React.JSX.Element | null {
  const allowed = useWriteAllowed(access);
  if (!allowed) return null;
  return (
    <Button type="button" variant="outline" size={size} className="gap-1.5" onClick={onClick}>
      <SquarePen className="h-4 w-4" />
      {label}
    </Button>
  );
}
