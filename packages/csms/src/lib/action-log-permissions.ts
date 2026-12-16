// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The signed-in user's permissions for the client action log (security review
 * AUTH-3). `auth.ts` sets the source once its store exists; `api.ts` reads it
 * before posting an action entry. It lives apart from both, since `auth.ts`
 * imports `api.ts`. None until a source is set.
 */
let source: () => readonly string[] = () => [];

export function setActionLogPermissionSource(next: () => readonly string[]): void {
  source = next;
}

export function actionLogPermissions(): readonly string[] {
  return source();
}
