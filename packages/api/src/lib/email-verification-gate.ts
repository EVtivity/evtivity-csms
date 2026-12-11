// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Portal route prefixes a driver whose email is not verified may use (sign-in and guest flows). */
export const EMAIL_VERIFY_EXEMPT_PREFIXES: readonly string[] = [
  '/v1/portal/auth/',
  '/v1/portal/guest/',
];

/** Portal routes, any method, a driver whose email is not verified may use. */
export const EMAIL_VERIFY_EXEMPT_PATHS: ReadonlySet<string> = new Set([
  '/v1/portal/driver/notification-preferences',
]);

/**
 * Exact method and route pairs a driver whose email is not verified may use: the portal reads
 * and answers the legal documents before any page, the verify email screen included.
 */
export const EMAIL_VERIFY_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  'GET /v1/portal/legal',
  'POST /v1/portal/legal/accept',
]);

/** True when the email verification check skips this request (`route` is the route pattern). */
export function emailVerificationExempt(method: string, route: string): boolean {
  if (!route.startsWith('/v1/portal/')) return true;
  if (EMAIL_VERIFY_EXEMPT_PREFIXES.some((p) => route.startsWith(p))) return true;
  if (EMAIL_VERIFY_EXEMPT_PATHS.has(route)) return true;
  return EMAIL_VERIFY_EXEMPT_ROUTES.has(`${method} ${route}`);
}
