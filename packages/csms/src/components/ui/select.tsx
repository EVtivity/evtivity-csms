// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useFieldDisabled } from '@/components/ui/field-lock';
import { cn } from '@/lib/utils';

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  /** Marks the control invalid: `aria-invalid` and the destructive border. */
  invalid?: boolean | undefined;
  /** Less space beside the text, for a narrow place such as the head of a calendar. */
  compact?: boolean | undefined;
}

const chevronUrl =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23717b8c' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")";

const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, invalid, compact, style, autoComplete = 'off', ...props }, ref) => {
    const disabled = useFieldDisabled(props.disabled);
    return (
      <select
        autoComplete={autoComplete}
        // A long option (a custom date range) never widens the field past its column on a phone.
        className={cn(
          'flex h-10 w-full max-w-full truncate appearance-none rounded-md border border-input bg-background bg-no-repeat px-3 py-2 pr-10 text-sm ring-offset-background focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
          compact === true && 'pr-7 pl-2',
          invalid === true && 'border-destructive',
          className,
        )}
        style={{
          backgroundImage: chevronUrl,
          backgroundPosition: compact === true ? 'right 0.5rem center' : 'right 0.75rem center',
          backgroundSize: '16px 16px',
          ...style,
        }}
        ref={ref}
        {...props}
        disabled={disabled}
        aria-invalid={invalid === true ? true : props['aria-invalid']}
      />
    );
  },
);
Select.displayName = 'Select';

export { Select };
