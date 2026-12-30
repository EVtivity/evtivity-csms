// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Link } from 'react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface PrevNextButtonsProps {
  prevLabel: string;
  nextLabel: string;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  /** Link targets instead of handlers; null disables that side (a list edge). */
  prevTo?: string | null | undefined;
  nextTo?: string | null | undefined;
  prevDisabled?: boolean | undefined;
  nextDisabled?: boolean | undefined;
  /**
   * `icon` (default): two outline 40 px buttons with a tooltip each.
   * `header`: the detail page header pair (44 px on phones), the labels shown under them.
   * `overlay`: the two buttons sit on the left and right edge of the picture they step through.
   */
  variant?: 'icon' | 'header' | 'overlay';
  /** Content between the buttons (the month they step through). */
  children?: React.ReactNode;
  className?: string;
  'data-testid'?: string;
}

/**
 * The one previous and next pair: stepping through records, pictures, tree
 * siblings or pages of cards. Each button names its target in `aria-label`.
 */
export function PrevNextButtons({
  prevLabel,
  nextLabel,
  onPrev,
  onNext,
  prevTo,
  nextTo,
  prevDisabled,
  nextDisabled,
  variant = 'icon',
  children,
  className,
  'data-testid': testId,
}: PrevNextButtonsProps): React.JSX.Element {
  const side = (
    direction: 'prev' | 'next',
    label: string,
    onClick: (() => void) | undefined,
    to: string | null | undefined,
    disabled: boolean | undefined,
  ): React.JSX.Element => {
    const Icon = direction === 'prev' ? ChevronLeft : ChevronRight;
    const off = disabled === true || to === null;
    const buttonVariant = variant === 'overlay' ? 'ghost' : 'outline';
    const size = variant === 'header' ? 'icon-header' : 'icon';
    const place = cn(
      variant === 'overlay' &&
        'absolute top-1/2 -translate-y-1/2 bg-background/80 hover:bg-background',
      variant === 'overlay' && (direction === 'prev' ? 'left-2' : 'right-2'),
    );
    const icon = (
      <Icon className={variant === 'overlay' ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
    );
    // A link that looks like the button, never a button in a link: that is two stops for a keyboard.
    const linked =
      to != null && !off ? (
        // The step takes the place of the record, so Back leaves to where the person came from.
        <Link
          to={to}
          replace
          aria-label={label}
          className={cn(buttonVariants({ variant: buttonVariant, size }), place)}
        >
          {icon}
        </Link>
      ) : (
        <Button
          type="button"
          variant={buttonVariant}
          size={size}
          aria-label={label}
          disabled={off}
          onClick={onClick}
          className={place}
        >
          {icon}
        </Button>
      );
    if (variant === 'header') {
      return (
        <div className="flex flex-col items-center gap-1">
          {linked}
          <span className="text-xs text-muted-foreground">{label}</span>
        </div>
      );
    }
    if (variant === 'overlay') return linked;
    return <Tooltip content={label}>{linked}</Tooltip>;
  };

  const prev = side('prev', prevLabel, onPrev, prevTo, prevDisabled);
  const next = side('next', nextLabel, onNext, nextTo, nextDisabled);
  if (variant === 'overlay') {
    return (
      <>
        {prev}
        {next}
      </>
    );
  }
  return (
    <div
      className={cn(
        'flex shrink-0 gap-2',
        variant === 'header' ? 'items-start' : 'items-center',
        className,
      )}
      data-testid={testId}
    >
      {prev}
      {children}
      {next}
    </div>
  );
}
