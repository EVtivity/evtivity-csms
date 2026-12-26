// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A real button around content the caller lays out (a menu row, a chart bar, a
 * thumbnail, an avatar): no box, padding or colors of its own, only the shared
 * focus ring. An action with a label or an icon of its own is a `Button`, a named
 * `*Button` or an icon button, never this.
 */
const PressArea = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, type = 'button', ...props }, ref) => (
  <button
    ref={ref}
    type={type}
    className={cn(
      'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
      className,
    )}
    {...props}
  />
));
PressArea.displayName = 'PressArea';

export { PressArea };
