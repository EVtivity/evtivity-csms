// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';

export type StatusDotTone = 'success' | 'muted' | 'faint' | 'warning' | 'primary' | 'destructive';

const TONE: Record<StatusDotTone, string> = {
  success: 'bg-success',
  muted: 'bg-muted-foreground',
  faint: 'bg-muted-foreground/30',
  warning: 'bg-warning',
  primary: 'bg-primary',
  destructive: 'bg-destructive',
};

const SIZE = { xs: 'h-1.5 w-1.5', sm: 'h-2 w-2', md: 'h-2.5 w-2.5' } as const;

interface StatusDotProps {
  /** `success` online or on, `muted` offline (grey, never red: owner decision 2026-12-12), `faint` off, `warning` waiting, `primary` charging or default, `destructive` a fault. */
  tone: StatusDotTone;
  /** An animated ping ring around the dot (live: online, charging). */
  ping?: boolean;
  size?: keyof typeof SIZE;
  /** A screen reader text; without it the dot is decoration beside a visible word. */
  label?: string | undefined;
  className?: string | undefined;
  testId?: string | undefined;
}

/** The small round status mark: online, offline, on, off or a session state. */
export function StatusDot({
  tone,
  ping = false,
  size = 'sm',
  label,
  className,
  testId,
}: StatusDotProps): React.JSX.Element {
  return (
    <span
      className={cn('relative inline-flex shrink-0', SIZE[size], className)}
      data-testid={testId}
      data-tone={tone}
    >
      {ping && (
        <span
          className={cn(
            'absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 motion-reduce:animate-none',
            TONE[tone],
          )}
          aria-hidden="true"
        />
      )}
      <span
        className={cn('relative inline-flex rounded-full', SIZE[size], TONE[tone])}
        aria-hidden="true"
      />
      {label != null && <span className="sr-only">{label}</span>}
    </span>
  );
}
