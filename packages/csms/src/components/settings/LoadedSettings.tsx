// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ErrorState, LoadingState } from '@/components/ui/content-state';

/**
 * Shows a settings form once the stored settings are there. A form shown earlier would
 * offer its default values as if they were the stored ones, and keep them once a field
 * is edited.
 */
export function LoadedSettings<T>({
  settings,
  loadFailed,
  onRetry,
  children,
}: {
  settings: T | undefined;
  loadFailed: boolean;
  onRetry: () => void;
  children: (settings: T) => React.ReactNode;
}): React.ReactNode {
  if (settings !== undefined) return children(settings);
  return loadFailed ? <ErrorState onRetry={onRetry} /> : <LoadingState />;
}
