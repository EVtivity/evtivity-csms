// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hasPermission, type Permission } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

/**
 * Who may use a write control; every shared write button requires it as `access`
 * and renders nothing when the viewer may not use it.
 * - Permissions: the ones the action's API route checks; all must hold.
 * - A boolean: a check made with a shared hook (OCPP command map, role ceiling,
 *   company-wide route, the gate of the enclosing form). Never a literal `true`.
 * - `'self'`: an action on the viewer's own account.
 * - `'local'`: changes only browser state and sends no request.
 */
export type WriteAccess = Permission | readonly Permission[] | boolean | 'self' | 'local';

/** The `access` prop of a shared write button. */
export interface WriteAccessProps {
  access: WriteAccess;
}

/** Whether the permissions allow the access, without hooks (tests and plain functions). */
export function writeAllowed(permissions: string[], access: WriteAccess): boolean {
  if (typeof access === 'boolean') return access;
  if (access === 'self' || access === 'local') return true;
  const required: readonly string[] = typeof access === 'string' ? [access] : access;
  return required.every((perm) => hasPermission(permissions, perm));
}

/** Hook: whether the signed-in user may use a write control with this access. */
export function useWriteAllowed(access: WriteAccess): boolean {
  const permissions = useAuth((s) => s.permissions);
  return writeAllowed(permissions, access);
}
