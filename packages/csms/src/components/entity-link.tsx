// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Link, type LinkProps } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';

/** Classes that only make text look clickable; plain text drops them. */
const LINK_ONLY_CLASS =
  /^(?:[a-z-]+:)*(?:text-link|underline|underline-offset-\S+|no-underline|cursor-pointer)$/;

/** The classes of a link that still apply to its text shown plain (layout, weight, size). */
export function plainTextClassName(className: string | undefined): string | undefined {
  if (className == null) return undefined;
  const kept = className
    .split(/\s+/)
    .filter((c) => c !== '' && !LINK_ONLY_CLASS.test(c) && !c.startsWith('hover:'))
    .join(' ');
  return kept === '' ? undefined : kept;
}

export interface EntityLinkProps extends Omit<LinkProps, 'to' | 'className'> {
  /** The CSMS page, a path with an optional query string (`/stations/abc?tab=sessions`). */
  to: string;
  className?: string;
  /**
   * What shows when the viewer cannot open the page. Default: the same
   * children as plain text. `null` shows nothing (a button-styled link).
   */
  fallback?: React.ReactNode;
  /** Kept on the plain text too, so a test finds the value either way. */
  'data-testid'?: string;
}

/**
 * A link to a CSMS page that renders as a link only when the viewer may open
 * the page (its read permission, all-site access for a company-wide page, a
 * fleet user's own pages), from the same rules as the page guard
 * (`navigation/route-access.ts`). Otherwise its text shows plain, never a link
 * to a page that refuses the viewer.
 */
export function EntityLink({
  to,
  className,
  fallback,
  children,
  'data-testid': testId,
  ...rest
}: EntityLinkProps): React.JSX.Element {
  const canOpen = useCanOpenPath();
  if (!canOpen(to)) {
    if (fallback !== undefined) return <>{fallback}</>;
    return (
      <span className={plainTextClassName(className)} data-testid={testId}>
        {children}
      </span>
    );
  }
  return (
    <Link to={to} className={className} data-testid={testId} {...rest}>
      {children}
    </Link>
  );
}
