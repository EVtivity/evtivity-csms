// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Loading, error and empty states come from the shared content states of each
 * app (`components/ui/content-state.tsx`: `LoadingState`, `ErrorState`,
 * `EmptyState`, CSMS `TableStateRow`; `ProgressLine` for an action in
 * progress), never hand-built text, rows or spinners (owner decision
 * 2026-12-12: empty states centered with an optional small icon, title, one
 * help sentence and an action). This guard scans both apps and fails on:
 *
 * - a load error text (`*.loadError`, `*.loadFailed`) rendered by hand;
 * - an empty text (`*.no...`, `*.empty...`) in a `TableCell` with `colSpan` or
 *   in an element whose class is both `text-center` and `text-muted-foreground`,
 *   or a left-aligned muted `*.no...` line (empty states are centered);
 * - a `Spinner` that is the only child of a centering `div`;
 * - `common.loading` rendered as text (an `<option>` placeholder excepted);
 * - `TableSkeleton` and `Loader2`.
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

const SHARED = /^(csms|portal)\/components\/ui\//;

/** `<app>/<file> <check>` with the reason. Keep this list short. */
const ALLOWED: Record<string, string> = {
  'csms/components/StationImages.tsx spinner-block':
    'an image placeholder while the thumbnail loads',
  'portal/components/ImageCarousel.tsx spinner-block': 'an image placeholder while the photo loads',
  'csms/components/layout/LiveOcppCommands.tsx load-error':
    'a one-line footer under the live log, which keeps its lines on screen',
  'csms/components/settings/PaymentProviderSettings.tsx load-error':
    'already the shared destructive Alert, with its Retry inside',
  'csms/components/SchemaForm.tsx plain-empty':
    'the note of an OCPP command without parameters inside its form, not an empty list',
  'csms/components/settings/CompanySettings.tsx plain-empty':
    'the placeholder of an image preview beside its upload control',
  'csms/components/ai/insights/InsightWrongVotesCard.tsx plain-empty':
    'a value placeholder of one vote row (no note given)',
  'csms/components/depot-systems/DepotSystemDetail.tsx table-empty':
    'a cell of a data row (a depot without stations beside its name), not a state row',
  'csms/components/token/TokenDetailsTab.tsx loading-text':
    'a value placeholder in a details list while the currency of the balance loads',
};

const CHECKS: Record<string, RegExp> = {
  'load-error': />\s*\{t\('[\w.]*(?:loadError|loadFailed)'\)\}/g,
  'table-empty':
    /<TableCell\b[^>]*colSpan[^>]*>\s*\{t\('[\w.]*\.(?:no[A-Z]\w*|empty\w*)'(?:,[^)]*)?\)\}\s*<\/TableCell>/g,
  'centered-empty':
    /className="[^"]*(?:text-center[^"]*text-muted-foreground|text-muted-foreground[^"]*text-center)[^"]*"[^>]*>\s*\{t\('[\w.]*\.(?:no[A-Z]\w*|empty\w*)'(?:,[^)]*)?\)\}\s*<\//g,
  'plain-empty':
    /<p className="(?:text-sm text-muted-foreground|text-muted-foreground text-sm|text-muted-foreground)">\s*\{t\('[\w.]*\.no[A-Z]\w*'(?:,[^)]*)?\)\}\s*<\/p>/g,
  'spinner-block': /<div className="[^"]*\bjustify-center\b[^"]*">\s*<Spinner\b[^>]*\/>\s*<\/div>/g,
  'loading-text': />\s*\{t\('common\.loading'\)\}\s*</g,
  'table-skeleton': /\bTableSkeleton\b/g,
  loader2: /\bLoader2\b/g,
};

function relative(path: string): string {
  const portal = path.indexOf('/portal/src/');
  if (portal !== -1) return `portal/${path.slice(portal + '/portal/src/'.length)}`;
  return `csms/${path.replace(/^(\.\.\/)+/, '')}`;
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** The checks a source fails, as `<check>:<line>`. */
export function contentStateProblems(source: string): string[] {
  const body = code(source);
  const out: string[] = [];
  for (const [name, re] of Object.entries(CHECKS)) {
    for (const m of body.matchAll(re)) {
      if (name === 'loading-text') {
        const before = body.slice(0, m.index);
        if (before.lastIndexOf('<option') > before.lastIndexOf('</option>')) continue;
      }
      const line = body.slice(0, m.index).split('\n').length;
      out.push(`${name}:${String(line)}`);
    }
  }
  return out;
}

const ALL = { ...CSMS_SOURCES, ...PORTAL_SOURCES };

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(ALL)) {
    const file = relative(path);
    if (SHARED.test(file)) continue;
    for (const problem of contentStateProblems(source)) {
      const check = problem.split(':')[0] ?? '';
      if (ALLOWED[`${file} ${check}`] == null) found.push(`${file}:${problem}`);
    }
  }
  return found.sort();
}

describe('content state guard', () => {
  it('scans both apps', () => {
    const files = Object.keys(ALL).map(relative);
    expect(files).toContain('csms/components/ui/content-state.tsx');
    expect(files).toContain('portal/components/ui/content-state.tsx');
  });

  it('draws every loading, error and empty state with the shared components', () => {
    expect(offenders()).toEqual([]);
  });

  it('detects each hand-built state', () => {
    expect(
      contentStateProblems('<p className="text-sm text-destructive">{t(\'common.loadError\')}</p>'),
    ).toEqual(['load-error:1']);
    expect(contentStateProblems("<TabPanel errorMessage={t('x.loadFailed')} />")).toEqual([]);
    expect(
      contentStateProblems(
        '<TableCell colSpan={4} className="text-center">{t(\'sites.noSites\')}</TableCell>',
      ),
    ).toEqual(['table-empty:1']);
    expect(
      contentStateProblems(
        '<p className="text-center text-muted-foreground">{t(\'auth.noAccount\')} <Link />',
      ),
    ).toEqual([]);
    expect(
      contentStateProblems(
        '<p className="py-6 text-center text-sm text-muted-foreground">{t(\'x.noItems\')}</p>',
      ),
    ).toEqual(['centered-empty:1']);
    expect(
      contentStateProblems('<div className="flex justify-center py-8"><Spinner /></div>'),
    ).toEqual(['spinner-block:1']);
    expect(contentStateProblems("<p>{t('common.loading')}</p>")).toEqual(['loading-text:1']);
    expect(
      contentStateProblems('<p className="text-sm text-muted-foreground">{t(\'x.noItems\')}</p>'),
    ).toEqual(['plain-empty:1']);
    expect(contentStateProblems('<option value="">{t(\'common.loading\')}</option>')).toEqual([]);
    expect(contentStateProblems("import { Loader2 } from 'lucide-react';")).toEqual(['loader2:1']);
  });

  it('keeps each allowed entry in use', () => {
    for (const key of Object.keys(ALLOWED)) {
      const [file, check] = key.split(' ');
      const entry = Object.entries(ALL).find(([path]) => relative(path) === file);
      expect(entry, `${file ?? ''} no longer exists`).toBeDefined();
      expect(
        contentStateProblems(entry?.[1] ?? '').some((p) => p.startsWith(`${check ?? ''}:`)),
        `${key} is no longer used`,
      ).toBe(true);
    }
  });
});
