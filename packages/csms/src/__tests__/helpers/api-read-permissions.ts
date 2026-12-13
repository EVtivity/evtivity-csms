// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hasPermission } from '@evtivity/lib/permissions';

/** The API route sources, read as text (the portal routes left out). */
const ROUTE_SOURCES = import.meta.glob<string>(
  ['../../../../api/src/routes/**/*.ts', '!**/__tests__/**', '!**/portal/**'],
  { query: '?raw', import: 'default', eager: true },
);

/** One operator GET route of the API, as its source declares it. */
export interface ApiReadRoute {
  /** The path under /v1 (`/sites/:id`). */
  path: string;
  /** Every permission its guard lists (all must hold); empty for an open route. */
  permissions: string[];
  /** The route declares `fleetScope: true` (a fleet user may call it). */
  fleetScope: boolean;
  /** The route's guard name (`authorize`, `authorizeStationData`, `selfService`, ...). */
  guard: string | null;
}

/**
 * The GET routes of the API route files with their permission guard, read from
 * the source (`app.get('<path>', { onRequest: [authorize('x')], ... })`), so a
 * CSMS test can answer a request the way the API would. A route registered
 * with a path held in a variable is not read.
 */
export function apiReadRoutes(): ApiReadRoute[] {
  const routes: ApiReadRoute[] = [];
  for (const source of Object.values(ROUTE_SOURCES)) {
    const call = /\.get\(\s*'([^']+)',\s*\{/g;
    let match: RegExpExecArray | null;
    while ((match = call.exec(source)) != null) {
      const rest = source.slice(match.index + match[0].length);
      const end = rest.search(/\basync\b|\n\s{2}\);/);
      const options = end === -1 ? rest : rest.slice(0, end);
      const guard = /\b(authorize\w*|selfService)\(([^)]*)\)/.exec(options);
      routes.push({
        path: match[1] ?? '',
        permissions:
          guard?.[2] == null ? [] : [...guard[2].matchAll(/'([^']+)'/g)].map((m) => m[1] ?? ''),
        fleetScope: /fleetScope:\s*true/.test(options),
        guard: guard?.[1] ?? null,
      });
    }
  }
  return routes;
}

/** The route a request URL (`/v1/sites?page=1`) reaches: static segments win over params. */
export function apiReadRouteFor(routes: ApiReadRoute[], url: string): ApiReadRoute | null {
  const pathname = url.split('?')[0]?.replace(/^\/v1/, '') ?? '';
  const parts = pathname.split('/');
  let best: { route: ApiReadRoute; score: number } | null = null;
  for (const route of routes) {
    const segments = route.path.split('/');
    if (segments.length !== parts.length) continue;
    let score = 0;
    const fits = segments.every((segment, i) => {
      if (segment.startsWith(':')) return parts[i] !== '';
      if (segment !== parts[i]) return false;
      score += 1;
      return true;
    });
    if (fits && (best == null || score > best.score)) best = { route, score };
  }
  return best?.route ?? null;
}

/** A viewer as the API decides a request: its effective permissions and its scope. */
export interface ApiViewer {
  permissions: readonly string[];
  fleetUser: boolean;
}

/**
 * Why the API refuses the viewer this GET request, or null when it answers it:
 * `unknown` for a route the scan did not find, `fleetScope` for a fleet user on a
 * route outside its scope, `permission` for a missing permission.
 */
export function apiReadRefusal(
  routes: ApiReadRoute[],
  url: string,
  viewer: ApiViewer,
): 'unknown' | 'fleetScope' | 'permission' | null {
  const route = apiReadRouteFor(routes, url);
  if (route == null) return 'unknown';
  if (route.guard == null) return null;
  if (viewer.fleetUser && route.guard !== 'selfService' && !route.fleetScope) return 'fleetScope';
  return route.permissions.every((p) => hasPermission([...viewer.permissions], p))
    ? null
    : 'permission';
}
