// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { analyticsPage } from '@evtivity/lib/google-analytics';
import appSource from '../../App.tsx?raw';
import { ANALYTICS_PAGES, PAGES_WITHOUT_ANALYTICS } from '../analytics-pages';

describe('the pages Google Analytics may learn of', () => {
  it('decides for every route of the app', () => {
    const decided: string[] = [...ANALYTICS_PAGES, ...PAGES_WITHOUT_ANALYTICS];
    const routes = [...appSource.matchAll(/\bpath="([^"]+)"/g)]
      .map((m) => m[1] ?? '')
      .filter((path) => path !== '*');
    expect(routes.length).toBeGreaterThan(30);
    // A nested route carries the end of its path only.
    const undecided = routes.filter(
      (path) => !decided.some((page) => page.endsWith(`/${path.replace(/^\//, '')}`)),
    );
    expect(undecided).toEqual([]);
  });

  it.each([
    '/reset-password',
    '/activate',
    '/verify-email',
    '/join-fleet',
    '/guest-session/abc123',
  ])('keeps %s from Google, its link holds a token', (path) => {
    expect(analyticsPage(path, ANALYTICS_PAGES)).toBeNull();
  });
});
