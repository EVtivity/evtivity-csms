// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Page headers come from the shared components (owner decision 2026-12-12):
 * `DetailPage` for every detail, create and edit page (Back, title, subtitle,
 * badges, nav, actions) and `ListPageHeader` for list and overview pages. This
 * guard fails on:
 *
 * - an `<h1` in a CSMS file outside those two components;
 * - a `BackButton` outside `DetailPage`;
 * - a portal `<h1` beside a Back control (`common.back`) outside the portal
 *   `PageHeader`, and a portal `ArrowLeft` (the portal Back is the
 *   `PageHeader` chevron).
 *
 * Places in `ALLOWED` keep their markup, each with a reason.
 */

const CSMS_SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

const PORTAL_SOURCES = import.meta.glob<string>(
  ['../../../../portal/src/**/*.tsx', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

const OWNERS = new Set([
  'portal/components/PageHeader.tsx',
  'csms/components/ui/detail-page.tsx',
  'csms/components/ui/list-page-header.tsx',
  'csms/components/back-button.tsx',
]);

/** `<app>/<file> <check>` with the reason. Keep this list short. */
const ALLOWED: Record<string, string> = {
  'csms/components/AuthBranding.tsx h1': 'the company name above every sign-in card (AuthLayout)',
  'csms/components/ServerDown.tsx h1': 'the full-screen Unable to Connect page, no app layout',
  'csms/components/ErrorBoundary.tsx h1': 'the crash screen, rendered when the page failed',
  'csms/components/AccessRefused.tsx h1': 'the centered access refused message in place of a page',
  'csms/pages/NotFound.tsx h1': 'the centered page not found message',
  'csms/components/settings/NotificationSettings.tsx h1':
    'the HTML of the default email layout template, not a page heading',
  'portal/pages/LegalDocument.tsx h1-back':
    'the public legal page: a Back to sign in link above the loading states, not a page header',
  'portal/pages/GuestCheckout.tsx arrow': 'Back in the guest checkout card header, no page heading',
  'portal/pages/GuestSession.tsx arrow':
    'the full-width Back to the charger action under a guest session',
  'portal/components/ImageCarousel.tsx arrow': 'the previous image control of the photo lightbox',
};

const CSMS_CHECKS: Record<string, (text: string) => boolean> = {
  h1: (text) => /<h1\b/.test(text),
  back: (text) => /<BackButton\b/.test(text),
};

const PORTAL_CHECKS: Record<string, (text: string) => boolean> = {
  'h1-back': (text) => /<h1\b/.test(text) && /t\('common\.back'\)/.test(text),
  arrow: (text) => /\bArrowLeft\b/.test(text),
};

function scan(
  app: 'csms' | 'portal',
  sources: Record<string, string>,
  checks: Record<string, (text: string) => boolean>,
): string[] {
  const out: string[] = [];
  for (const [path, text] of Object.entries(sources)) {
    const file = `${app}/${path.replace(/^(\.\.\/)+(portal\/src\/)?/, '')}`;
    if (OWNERS.has(file) || file.startsWith(`${app}/components/ui/`)) continue;
    for (const [name, check] of Object.entries(checks)) {
      if (check(text)) out.push(`${file} ${name}`);
    }
  }
  return out;
}

function findings(): string[] {
  return [
    ...scan('csms', CSMS_SOURCES, CSMS_CHECKS),
    ...scan('portal', PORTAL_SOURCES, PORTAL_CHECKS),
  ].sort();
}

describe('page header guard', () => {
  it('finds every page heading and Back button in the shared header components', () => {
    expect(findings().filter((f) => !(f in ALLOWED))).toEqual([]);
  });

  it('has no stale ALLOWED entry', () => {
    const found = new Set(findings());
    expect(Object.keys(ALLOWED).filter((k) => !found.has(k))).toEqual([]);
  });

  it('scans the portal pages', () => {
    expect(Object.keys(PORTAL_SOURCES).some((p) => p.endsWith('pages/ChargerDetail.tsx'))).toBe(
      true,
    );
  });

  it('scans the CSMS pages', () => {
    expect(Object.keys(CSMS_SOURCES).some((p) => p.endsWith('pages/StationDetail.tsx'))).toBe(true);
  });
});
