// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Children, isValidElement } from 'react';
import { Info } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tooltip } from './tooltip';

/** The plain text of the help, also inside elements that only lay it out. */
function plainText(node: React.ReactNode): string {
  return Children.toArray(node)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      return isValidElement<{ children?: React.ReactNode }>(child)
        ? plainText(child.props.children)
        : '';
    })
    .filter((part) => part !== '')
    .join(' ');
}

/**
 * A label with its help: the label text, then the info circle icon (owner
 * decision 2026-12-12: one help icon everywhere). The tooltip opens while the
 * label or the icon is hovered, or the icon has keyboard focus. Without
 * `children` it is the icon alone (beside a label rendered elsewhere). Without
 * `label` the icon is named by the help text itself.
 */
export function HelpTip({
  content,
  label,
  children,
  side = 'top',
  className,
  testId,
}: {
  content: React.ReactNode;
  /** The accessible name of the icon; defaults to the help text. */
  label?: string | undefined;
  /** The label text shown before the icon. */
  children?: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string | undefined;
  testId?: string | undefined;
}): React.JSX.Element {
  const text = plainText(content);
  const name = label ?? (text === '' ? undefined : text);
  return (
    <Tooltip content={content} side={side}>
      <span className={cn('inline-flex items-center gap-1', className)}>
        {children}
        <span
          tabIndex={0}
          role="img"
          aria-label={name}
          data-testid={testId}
          className="inline-flex cursor-help rounded-sm text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Info className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </span>
    </Tooltip>
  );
}
