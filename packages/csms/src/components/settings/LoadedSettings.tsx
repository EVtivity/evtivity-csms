// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Permission } from '@evtivity/lib/permissions';
import { MissingPermissionNote } from '@/components/MissingPermissionNote';
import { AccessRefused } from '@/components/AccessRefused';
import { accessEnded } from '@/lib/access-ended';
import { ErrorState, LoadingState } from '@/components/ui/content-state';

/**
 * The settings of a tab did not load. Somebody who lost the right to them, or the access to every
 * site, while the page was open reads that instead of a Retry that cannot help.
 */
export function SettingsLoadError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}): React.JSX.Element {
  const ended = accessEnded(error);
  return ended != null ? <AccessRefused reason={ended} /> : <ErrorState onRetry={onRetry} />;
}

/**
 * Shows a settings form once the stored settings are there. A form shown earlier would
 * offer its default values as if they were the stored ones, and keep them once a field
 * is edited. A person who may open the tab but not read the settings gets a note that names
 * the missing permission.
 */
export function LoadedSettings<T>({
  settings,
  loadFailed,
  error,
  missingPermission,
  onRetry,
  children,
}: {
  settings: T | undefined;
  loadFailed: boolean;
  /** The error of the load: it says when the person may not read the settings any more. */
  error: unknown;
  /** The permission this person lacks to read the settings: they are not loaded then. */
  missingPermission?: Permission | undefined;
  onRetry: () => void;
  children: (settings: T) => React.ReactNode;
}): React.ReactNode {
  if (missingPermission != null) return <MissingPermissionNote permission={missingPermission} />;
  if (settings !== undefined) return children(settings);
  return loadFailed ? <SettingsLoadError error={error} onRetry={onRetry} /> : <LoadingState />;
}
