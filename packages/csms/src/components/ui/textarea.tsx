// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useFieldLocked } from '@/components/ui/field-lock';
import { cn } from '@/lib/utils';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Marks the control invalid: `aria-invalid` and the destructive border. */
  invalid?: boolean | undefined;
}

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, invalid, ...props }, ref) => {
    const locked = useFieldLocked() && props.readOnly !== true;
    return (
      <textarea
        className={cn(
          'flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 resize-y',
          invalid === true && 'border-destructive',
          className,
        )}
        ref={ref}
        {...props}
        disabled={locked || props.disabled}
        aria-invalid={invalid === true ? true : props['aria-invalid']}
      />
    );
  },
);
Textarea.displayName = 'Textarea';

export { Textarea };
