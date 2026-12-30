// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Check, Copy } from 'lucide-react';
import { useCopyFeedback } from '@/components/ui/copy-feedback';

/** An id that copies itself on click, with the shared check mark and "Copied" bubble. */
export function CopyableId({
  id,
  wrap = false,
  className,
}: {
  id: string;
  /** Shows a long id over several lines: one a person made up and has to read. */
  wrap?: boolean;
  className?: string;
}): React.JSX.Element {
  const { ref, copied, copy, bubble } = useCopyFeedback<HTMLButtonElement>();

  return (
    <button
      ref={ref}
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        copy(id);
      }}
      className={`inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground${className != null ? ` ${className}` : ''}`}
    >
      {wrap ? (
        <span className="min-w-0 text-left wrap-anywhere">{id}</span>
      ) : (
        <span className="min-w-0 truncate" title={id}>
          {id}
        </span>
      )}
      {copied ? (
        <Check className="h-3.5 w-3.5 shrink-0 text-success" />
      ) : (
        <Copy className="h-3.5 w-3.5 shrink-0" />
      )}
      {bubble}
    </button>
  );
}
