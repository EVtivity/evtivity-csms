// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { HelpCircle } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Tooltip } from '@/components/ui/tooltip';

/** A text label with its help in a hover tooltip, for a control with no htmlFor. */
export function HintedLabel({ label, hint }: { label: string; hint: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5 text-sm font-medium">
      <span>{label}</span>
      <Tooltip content={hint} side="top">
        <span
          tabIndex={0}
          className="rounded-sm text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HelpCircle className="h-3.5 w-3.5" />
        </span>
      </Tooltip>
    </div>
  );
}

/** The label of a form field with its help text in a hover tooltip. */
export function FieldLabel({
  htmlFor,
  label,
  hint,
}: {
  htmlFor: string;
  label: string;
  hint?: string;
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {hint != null && (
        <Tooltip content={hint} side="top">
          <span
            tabIndex={0}
            className="rounded-sm text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </span>
        </Tooltip>
      )}
    </div>
  );
}
