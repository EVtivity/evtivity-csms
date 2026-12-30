// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});

import { ROUTE_ACCESS } from '@/navigation/route-access';
import { SITE_LOOKUP, STATION_LOOKUP } from '@/components/picker-lookups';
import { apiReadRouteFor, apiReadRoutes } from '../../__tests__/helpers/api-read-permissions';

/**
 * Every search picker of the CSMS is an `EntityCombobox`, which reads its list
 * only for a viewer who may read its source page (`source`, a `ROUTE_ACCESS`
 * prefix; `useCanReadSource`). This guard fails when a picker names no source,
 * a source that is not a page rule, or a source whose permission is not the one
 * its list route answers to (`SOURCE_OF_LIST`, checked against the API route
 * guards read from the API source).
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The page whose permission a list route answers to (the API's `authorize()`). */
const SOURCE_OF_LIST: Record<string, string> = {
  '/v1/sites': '/sites',
  '/v1/stations': '/stations',
  '/v1/drivers': '/drivers',
  '/v1/fleets': '/fleets',
  '/v1/users': '/users',
  '/v1/ocpi/partners': '/roaming',
  '/v1/pricing-groups': '/pricing',
  '/v1/payment-terminals': '/payment-terminals',
  '/v1/config-templates': '/station-configurations',
  '/v1/smart-charging/templates': '/smart-charging',
  '/v1/local-controllers': '/local-controllers',
  '/v1/invoices': '/invoices',
};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

interface PickerUse {
  line: number;
  source: string | null;
  listPath: string | null;
}

export function pickerUses(text: string): PickerUse[] {
  return [...text.matchAll(/<EntityCombobox\b[\s\S]*?\/>/g)].map((m) => ({
    line: text.slice(0, m.index).split('\n').length,
    source: /\bsource="([^"]+)"/.exec(m[0])?.[1] ?? null,
    listPath: /\blistPath=(?:"([^"]+)"|\{`([^`$]+))/.exec(m[0])?.slice(1).find(Boolean) ?? null,
  }));
}

/** The list route a list path starts with (`/v1/fleets/${id}/cards` is a fleet list). */
function listRoute(listPath: string): string | null {
  const keys = Object.keys(SOURCE_OF_LIST).sort((a, b) => b.length - a.length);
  return keys.find((k) => listPath === k || listPath.startsWith(`${k}/`)) ?? null;
}

describe('picker source guard', () => {
  const files = Object.entries(SOURCES).map(([path, text]) => [relative(path), text] as const);
  const uses = files.flatMap(([file, text]) => pickerUses(text).map((u) => ({ file, ...u })));

  it('finds the shared pickers', () => {
    expect(uses.length).toBeGreaterThanOrEqual(12);
    expect(uses.map((u) => u.file)).toContain('components/site-combobox.tsx');
  });

  it('reads the source and list path of a picker', () => {
    expect(
      pickerUses('<EntityCombobox\n  source="/fleets"\n  listPath={`/v1/fleets/${id}/cards`}\n/>'),
    ).toEqual([{ line: 1, source: '/fleets', listPath: '/v1/fleets/' }]);
    expect(pickerUses('<EntityCombobox listPath="/v1/sites" />')[0]?.source).toBeNull();
  });

  it('maps every list route to the page whose permission the API guard names', () => {
    const routes = apiReadRoutes();
    const bad = Object.entries(SOURCE_OF_LIST).filter(([list, page]) => {
      const guard = apiReadRouteFor(routes, list)?.permissions ?? [];
      const rule = ROUTE_ACCESS.find((r) => r.prefix === page);
      return rule?.permission == null || guard.length !== 1 || guard[0] !== rule.permission;
    });
    expect(bad).toEqual([]);
  });

  it('gives every picker a page rule as its source', () => {
    const prefixes = new Set(ROUTE_ACCESS.map((r) => r.prefix));
    const bad = uses
      .filter((u) => u.source == null || !prefixes.has(u.source))
      .map((u) => `${u.file}:${String(u.line)} ${String(u.source)}`);
    expect(bad).toEqual([]);
  });

  it('matches each lookup to the permission of its API lookup routes', () => {
    const routes = apiReadRoutes();
    for (const lookup of [SITE_LOOKUP, STATION_LOOKUP]) {
      for (const url of [lookup.listPath, lookup.itemPath('x_1')]) {
        const route = apiReadRouteFor(routes, url);
        expect(route?.path, url).toMatch(/^\/lookups\//);
        expect(route?.permissions, url).toEqual([...lookup.permissions]);
      }
    }
  });

  it('matches every picker source to the permission of its list route', () => {
    const bad = uses
      .filter((u) => {
        const route = u.listPath == null ? null : listRoute(u.listPath);
        return route == null || SOURCE_OF_LIST[route] !== u.source;
      })
      .map((u) => `${u.file}:${String(u.line)} ${String(u.listPath)} -> ${String(u.source)}`);
    expect(bad).toEqual([]);
  });
});
