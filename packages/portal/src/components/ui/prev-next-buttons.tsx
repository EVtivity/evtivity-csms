// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface PrevNextButtonsProps {
  prevLabel: string;
  nextLabel: string;
  onPrev: () => void;
  onNext: () => void;
  prevDisabled?: boolean | undefined;
  nextDisabled?: boolean | undefined;
  /** Content between the buttons (the month they step through). */
  children?: React.ReactNode;
  className?: string;
}

/** The one previous and next pair of the portal: ghost icon buttons named by their target. */
export function PrevNextButtons({
  prevLabel,
  nextLabel,
  onPrev,
  onNext,
  prevDisabled,
  nextDisabled,
  children,
  className,
}: PrevNextButtonsProps): React.JSX.Element {
  return (
    <div className={cn('flex items-center justify-center gap-4', className)}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={prevLabel}
        disabled={prevDisabled}
        onClick={onPrev}
      >
        <ChevronLeft className="h-5 w-5" aria-hidden="true" />
      </Button>
      {children}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={nextLabel}
        disabled={nextDisabled}
        onClick={onNext}
      >
        <ChevronRight className="h-5 w-5" aria-hidden="true" />
      </Button>
    </div>
  );
}
