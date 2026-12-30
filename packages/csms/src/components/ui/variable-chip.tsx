// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useFieldDisabled } from '@/components/ui/field-lock';
import { Tooltip } from '@/components/ui/tooltip';

interface VariableChipProps {
  /** The variable name, shown and inserted as `{{name}}`. */
  name: string;
  /** What the variable holds, shown in a tooltip on hover and focus. */
  description?: string | undefined;
  onInsert: (name: string) => void;
  /** Lets the chip be dragged into an editor as `{{name}}` text. */
  draggable?: boolean | undefined;
}

/** A template variable that a click (or a drag) inserts into the text being edited. */
export function VariableChip({
  name,
  description,
  onInsert,
  draggable,
}: VariableChipProps): React.JSX.Element {
  const disabled = useFieldDisabled(undefined) === true;
  const text = `{{${name}}}`;
  const chip = (
    <button
      type="button"
      disabled={disabled}
      draggable={disabled ? false : draggable}
      onDragStart={
        draggable === true
          ? (e) => {
              e.dataTransfer.setData('text/plain', text);
              e.dataTransfer.effectAllowed = 'copy';
            }
          : undefined
      }
      onClick={() => {
        onInsert(name);
      }}
      className="cursor-pointer select-none rounded-sm bg-muted px-2 py-1 text-sm transition-colors hover:bg-muted/80 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
    >
      {text}
    </button>
  );
  return description != null && description !== '' ? (
    <Tooltip content={description}>{chip}</Tooltip>
  ) : (
    chip
  );
}
