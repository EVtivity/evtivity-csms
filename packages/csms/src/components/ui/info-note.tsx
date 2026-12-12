// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AlertTriangle, Info } from 'lucide-react';
import { cn } from '@/lib/utils';

interface InfoNoteProps {
  children: React.ReactNode;
  /** `warning` marks a field warning: amber text and a small AlertTriangle icon. */
  tone?: 'info' | 'warning';
  /** `status` or `alert` when the note appears as the result of an action. */
  role?: 'status' | 'alert';
  className?: string;
}

/**
 * Inline info note with the standard blue accent and Info icon. Use anywhere a
 * short hint sits next to a form field or section ("Reservation will be
 * scheduled and activated at the start time", etc.). Single source of truth so
 * every note in the dashboard renders identically. `tone="warning"` draws a
 * field warning (AlertTriangle, `text-warning-text`).
 */
export function InfoNote({
  children,
  tone = 'info',
  role,
  className,
}: InfoNoteProps): React.JSX.Element {
  const Icon = tone === 'warning' ? AlertTriangle : Info;
  return (
    <p
      role={role}
      className={cn(
        'flex items-start gap-1 text-xs',
        tone === 'warning' ? 'text-warning-text' : 'text-info',
        className,
      )}
    >
      <Icon className="h-3 w-3 mt-0.5 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}
