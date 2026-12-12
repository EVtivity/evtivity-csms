// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';

interface CardSectionProps extends React.HTMLAttributes<HTMLElement> {
  /** `fieldset` groups form fields under a `legend`; `section` and `div` hold anything else. */
  as?: 'div' | 'section' | 'fieldset';
}

/**
 * An inset bordered block inside a card: a sub-section of a settings card
 * (one AI provider, the local CA), a passkey prompt or a status box. The
 * caller sets the inner spacing (`space-y-4`) and layout; a real card of its
 * own is `Card`.
 */
export function CardSection({
  as: Element = 'div',
  className,
  ...props
}: CardSectionProps): React.JSX.Element {
  return <Element className={cn('min-w-0 rounded-lg border p-4', className)} {...props} />;
}
