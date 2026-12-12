// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { LucideIcon } from 'lucide-react';
import { EmptyState } from '@/components/ui/content-state';

interface GuidedEmptyStateProps {
  title: string;
  description: string;
  /** A small muted icon above the title. */
  icon?: LucideIcon | undefined;
  /** The first actions to take, such as adding the first record. */
  actions?: React.ReactNode;
  className?: string;
}

/** An empty list that says what belongs there and how to start it (`EmptyState` with a title). */
export function GuidedEmptyState({
  title,
  description,
  icon,
  actions,
  className,
}: GuidedEmptyStateProps): React.JSX.Element {
  return (
    <EmptyState
      icon={icon}
      title={title}
      description={description}
      action={actions}
      className={className}
    />
  );
}
