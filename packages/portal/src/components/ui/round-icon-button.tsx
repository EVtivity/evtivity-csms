// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { LucideIcon } from 'lucide-react';
import { PressArea } from '@/components/ui/press-area';
import { cn } from '@/lib/utils';

export interface RoundIconButtonProps {
  icon: LucideIcon;
  /** The accessible name. */
  title: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** `muted` (default): the page header. `overlay`: on top of a picture. */
  tone?: 'muted' | 'overlay';
  /** Fills the icon in the warning color (the star of a driver with favorites). */
  highlighted?: boolean;
  /** `lg` for the previous and next arrows of the image viewer. */
  iconSize?: 'default' | 'lg';
  /** A `CountBadge` on the corner. */
  badge?: React.ReactNode;
  /** Layout classes only (position), never size or colors. */
  className?: string;
}

/** A round icon button with a filled background: the portal header and the image viewer. */
export function RoundIconButton({
  icon: Icon,
  title,
  onClick,
  tone = 'muted',
  highlighted = false,
  iconSize = 'default',
  badge,
  className,
}: RoundIconButtonProps): React.JSX.Element {
  return (
    <PressArea
      onClick={onClick}
      aria-label={title}
      className={cn(
        'relative flex items-center justify-center rounded-full transition-colors',
        tone === 'overlay'
          ? 'bg-black/50 p-2 text-white hover:bg-black/70'
          : 'h-10 w-10 bg-muted hover:bg-muted/80',
        tone === 'muted' &&
          (highlighted ? 'text-warning-text' : 'text-muted-foreground hover:text-foreground'),
        className,
      )}
    >
      <Icon
        className={iconSize === 'lg' ? 'h-6 w-6' : 'h-5 w-5'}
        fill={highlighted ? 'currentColor' : 'none'}
        aria-hidden="true"
      />
      {badge}
    </PressArea>
  );
}
