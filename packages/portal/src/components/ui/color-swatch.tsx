// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PressArea } from '@/components/ui/press-area';
import { cn } from '@/lib/utils';

export interface ColorSwatchProps {
  /** Hex color without the leading `#`. */
  color: string;
  selected: boolean;
  onSelect: () => void;
}

/** One color of a `radiogroup` (the avatar colors): a round swatch with a ring while selected. */
export function ColorSwatch({ color, selected, onSelect }: ColorSwatchProps): React.JSX.Element {
  return (
    <PressArea
      role="radio"
      aria-checked={selected}
      aria-label={`#${color}`}
      className={cn('h-8 w-8 rounded-full border', selected && 'ring-2 ring-ring ring-offset-2')}
      style={{ backgroundColor: `#${color}` }}
      onClick={onSelect}
    />
  );
}
