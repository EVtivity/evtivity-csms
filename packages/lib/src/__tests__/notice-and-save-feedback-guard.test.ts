// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Notices and save feedback look the same everywhere in the CSMS and the
// portal (frontend/ui.md, "Notices" and "Save feedback"). This scans the
// frontend source and fails on:
// - a hand-built notice box (a class list with a status border and a status
//   background) instead of the shared `Alert`;
// - an `Alert` whose leading icon is not the one of its variant (info `Info`,
//   warning `AlertTriangle`, destructive `AlertCircle`, success
//   `CheckCircle2`);
// - the brand logo loader (`Spinner`) inside a button: a pending button shows
//   `ButtonPendingLabel` or `ButtonSpinner`;
// - a hand-built inline success line (a `<p>` or `<span>` with `text-success`
//   and content) instead of `SavedMessage` or `StatusMessage`;
// - a hand-built field warning (a `<p>` with `text-warning-text`) instead of
//   `InfoNote tone="warning"`;
// - a button label swapped for progress text ("Saving...", "Importing...")
//   instead of the pending ring (`ButtonPendingLabel` or a shared button's
//   `pending`);
// - `ButtonSpinner` used outside the shared button files: a pending button
//   draws its ring through `ButtonPendingLabel` or a shared button.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

const VARIANT_ICON: Record<string, string> = {
  info: 'Info',
  warning: 'AlertTriangle',
  destructive: 'AlertCircle',
  success: 'CheckCircle2',
};
const STATUS_ICONS = new Set(Object.values(VARIANT_ICON));

// Status-colored boxes that are not notices, each with the reason.
const BOX_ALLOWED: Record<string, string> = {
  'csms/src/components/load-management/PowerBar.tsx': 'a bar segment of the power chart',
  'csms/src/components/ai/ConfirmActionCard.tsx': 'the AI confirm card itself',
};

// Spinners inside a button that mark loading of content, not a button action.
const SPINNER_ALLOWED: Record<string, string> = {
  'csms/src/components/StationImages.tsx': 'a thumbnail loading inside its button',
  'csms/src/components/ai/ToolSteps.tsx': 'a running AI tool inside its expand toggle',
};

// Places that draw `ButtonSpinner` themselves, each with the reason.
const BUTTON_SPINNER_ALLOWED: Record<string, string> = {
  'csms/src/components/ai/AiPanel.tsx':
    'the icon-only Send of the assistant composer swaps its icon for the ring while a file uploads',
  'csms/src/components/support/MessageThread.tsx':
    'the AI draft Stop button shows the ring while the draft streams',
};

// Success-colored text that is a value, not a result message, each with the reason.
const SUCCESS_TEXT_ALLOWED: Record<string, string> = {
  'csms/src/components/SessionsTable.tsx': 'the CO2 avoided value of a table cell',
  'csms/src/components/session/SessionDetailsTab.tsx': 'the CO2 avoided value of a details row',
  'portal/src/components/PricingDisplay.tsx': 'the free vend price line',
  'portal/src/pages/SessionDetail.tsx': 'the CO2 avoided value of the session',
  'portal/src/pages/Activity.tsx': 'the CO2 avoided total of the month',
};

// Warning-colored paragraphs that are not field warnings, each with the reason.
const WARNING_TEXT_ALLOWED: Record<string, string> = {
  'csms/src/components/ai/ConfirmActionCard.tsx': 'the link count line of the AI confirm card',
};

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__' && entry.name !== 'node_modules') {
        files.push(...sourceFiles(full));
      }
    } else if (/\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (_line, lead: string) => lead);
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

/** The end of the JSX tag that starts at `start`, and whether it closes itself. */
function tagEnd(source: string, start: number): { end: number; selfClosing: boolean } {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (quote != null) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return { end: i, selfClosing: source[i - 1] === '/' };
  }
  return { end: source.length, selfClosing: false };
}

/** Indexes of `<Spinner` tags inside a `Button` or `button` element. */
function spinnersInButtons(source: string, forceButton: boolean): number[] {
  const re = /<\/?(Button|button)\b|<Spinner\b/g;
  let depth = 0;
  const hits: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) != null) {
    if (m[0].startsWith('</')) depth = Math.max(0, depth - 1);
    else if (m[0] === '<Spinner') {
      if (depth > 0 || forceButton) hits.push(m.index);
    } else if (!tagEnd(source, m.index).selfClosing) depth++;
  }
  return hits;
}

/** Each `<Alert` with its literal variant (or `dynamic`) and its first child component. */
function alertsOf(source: string): { index: number; variant: string; icon: string }[] {
  const out: { index: number; variant: string; icon: string }[] = [];
  const re = /<Alert\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) != null) {
    const { end } = tagEnd(source, m.index);
    const open = source.slice(m.index, end + 1);
    const literal = /variant="([a-z]+)"/.exec(open)?.[1];
    const variant = literal ?? (/variant=\{/.test(open) ? 'dynamic' : 'default');
    const close = source.indexOf('</Alert>', end);
    const body = source.slice(end + 1, close === -1 ? undefined : close);
    const icon = /<([A-Z][A-Za-z0-9]*)\b/.exec(body)?.[1] ?? '';
    out.push({ index: m.index, variant, icon });
  }
  return out;
}

/** The element names directly inside an `<Alert>` body, in order. */
function alertChildTags(body: string): string[] {
  const out: string[] = [];
  const re = /<(\/?)([A-Za-z][\w.]*)/g;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) != null) {
    if (m[1] === '/') {
      depth--;
      continue;
    }
    const { end, selfClosing } = tagEnd(body, m.index);
    if (depth === 0) out.push(m[2] ?? '');
    if (!selfClosing) depth++;
    re.lastIndex = end + 1;
  }
  return out;
}

/** Each `<Alert>` whose title and description sit side by side in its flex row. */
function unwrappedAlertTitles(source: string): number[] {
  const out: number[] = [];
  const re = /<Alert\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) != null) {
    const { end } = tagEnd(source, m.index);
    const close = source.indexOf('</Alert>', end);
    const tags = alertChildTags(source.slice(end + 1, close === -1 ? undefined : close));
    if (tags.includes('AlertTitle') && tags.includes('AlertDescription')) out.push(m.index);
  }
  return out;
}

const STATUS = '(?:warning|info|destructive|success)';
const BOX = new RegExp(
  `className="[^"]*\\bborder-${STATUS}\\b[^"]*\\bbg-${STATUS}\\/|className="[^"]*\\bbg-${STATUS}\\/[^"]*\\bborder-${STATUS}\\b|<Card className="[^"]*\\bborder-${STATUS}\\b`,
  'g',
);
/** Each `<p>` or `<span>` with content whose literal class list holds `color`. */
function coloredText(source: string, color: string, tags: string[]): number[] {
  const out: number[] = [];
  const re = new RegExp(`<(${tags.join('|')})\\b`, 'g');
  const colorRe = new RegExp(`className="[^"]*\\b${color}\\b`);
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) != null) {
    const { end, selfClosing } = tagEnd(source, m.index);
    if (selfClosing || !colorRe.test(source.slice(m.index, end + 1))) continue;
    const close = source.indexOf(`</${m[1] ?? ''}>`, end);
    if (source.slice(end + 1, close === -1 ? undefined : close).trim() !== '') out.push(m.index);
  }
  return out;
}

// A ternary that swaps a label for progress text: `pending ? t('a') : t('b')`.
const PENDING_LABEL =
  /\b[\w.]*(?:isPending|[pP]ending|[lL]oading|[sS]ending|[sS]aving|[sS]ubmitting)\s*\?\s*t\('[^']+'\)\s*:\s*t\(/g;

/** Progress text that stands for a value on the page, not on a button. */
const PENDING_TEXT_ALLOWED: Record<string, string> = {
  'csms/src/components/pricing/TariffScopeFields.tsx': 'the name of a site that is still loading',
};

const isButtonSpinnerHome = (rel: string): boolean =>
  /\/components\/ui\//.test(rel) ||
  /\/ButtonPendingLabel\.tsx$/.test(rel) ||
  /\/components\/[a-z-]+-button\.tsx$/.test(rel);

const files = FRONTEND_SRC.flatMap((dir) => sourceFiles(path.join(PACKAGES_DIR, dir)));
const isShared = (rel: string): boolean =>
  /\/components\/ui\//.test(rel) || /\/saved-message\.tsx$/.test(rel);

describe('notices and save feedback use the shared components', () => {
  it('scans the frontend source', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('reads samples the way the scans expect', () => {
    expect(
      spinnersInButtons('<Button className="relative"><Spinner /></Button>', false),
    ).toHaveLength(1);
    expect(spinnersInButtons('<Button onClick={() => {}} /><div><Spinner /></div>', false)).toEqual(
      [],
    );
    expect(alertsOf('<Alert variant="warning">\n<AlertTriangle className="h-4 w-4" />')[0]).toEqual(
      {
        index: 0,
        variant: 'warning',
        icon: 'AlertTriangle',
      },
    );
    expect(
      '<div className="rounded-md border border-warning/40 bg-warning/10 p-3">'.match(BOX),
    ).not.toBeNull();
    expect(
      coloredText('<p className="text-sm text-success">{t(\'a\')}</p>', 'text-success', ['p']),
    ).toHaveLength(1);
    expect(
      coloredText(
        '<span className="text-xs text-success" data-testid="x">\n{t(\'a\')}\n</span>',
        'text-success',
        ['p', 'span'],
      ),
    ).toHaveLength(1);
    expect(
      coloredText('<Check className="h-3 w-3 text-success" />', 'text-success', ['p', 'span']),
    ).toEqual([]);
    expect(
      coloredText('<p className="text-xs text-warning-text">{x}</p>', 'text-warning-text', ['p']),
    ).toHaveLength(1);
  });

  it('builds no notice box by hand', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (isShared(rel)) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      for (const m of source.matchAll(BOX)) {
        if (BOX_ALLOWED[rel] != null) continue;
        offenders.push(`${rel}:${String(lineOf(source, m.index))} use the shared Alert`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('gives every Alert the icon of its variant', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (isShared(rel)) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      for (const { index, variant, icon } of alertsOf(source)) {
        const at = `${rel}:${String(lineOf(source, index))}`;
        if (variant === 'default') offenders.push(`${at} give the Alert a variant`);
        else if (variant === 'dynamic') {
          if (!STATUS_ICONS.has(icon)) offenders.push(`${at} lead with a status icon, not ${icon}`);
        } else if (icon !== VARIANT_ICON[variant]) {
          offenders.push(
            `${at} ${variant} leads with ${String(VARIANT_ICON[variant])}, not ${icon}`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('wraps an Alert title and its description in one element after the icon', () => {
    expect(
      unwrappedAlertTitles(
        '<Alert variant="info"><Info /><AlertTitle>T</AlertTitle><AlertDescription>D</AlertDescription></Alert>',
      ),
    ).toHaveLength(1);
    expect(
      unwrappedAlertTitles(
        '<Alert variant="info"><Info /><div><AlertTitle>T</AlertTitle><AlertDescription>D</AlertDescription></div></Alert>',
      ),
    ).toHaveLength(0);
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (isShared(rel)) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      for (const index of unwrappedAlertTitles(source)) {
        offenders.push(
          `${rel}:${String(lineOf(source, index))} wrap AlertTitle and AlertDescription in one div`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });

  it('shows no logo loader inside a button', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (/\/components\/ui\/spinner\.tsx$/.test(rel) || SPINNER_ALLOWED[rel] != null) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      const force = /-button\.tsx$/.test(rel) || /\/components\/ui\/confirm-dialog\.tsx$/.test(rel);
      for (const index of spinnersInButtons(source, force)) {
        offenders.push(
          `${rel}:${String(lineOf(source, index))} use ButtonPendingLabel or ButtonSpinner`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });

  it('shows inline success through SavedMessage or StatusMessage', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (isShared(rel) || SUCCESS_TEXT_ALLOWED[rel] != null) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      for (const index of coloredText(source, 'text-success', ['p', 'span'])) {
        offenders.push(
          `${rel}:${String(lineOf(source, index))} use SavedMessage or StatusMessage tone="success"`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });

  it('shows field warnings through InfoNote tone="warning"', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (/\/components\/ui\//.test(rel) || WARNING_TEXT_ALLOWED[rel] != null) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      for (const index of coloredText(source, 'text-warning-text', ['p'])) {
        offenders.push(`${rel}:${String(lineOf(source, index))} use InfoNote tone="warning"`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('never swaps a button label for progress text', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (PENDING_TEXT_ALLOWED[rel] != null) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      for (const m of source.matchAll(PENDING_LABEL)) {
        // An <option> placeholder may say it is loading: no ring can show there.
        if (source.lastIndexOf('<option', m.index) > source.lastIndexOf('</option>', m.index)) {
          continue;
        }
        offenders.push(
          `${rel}:${String(lineOf(source, m.index))} keep the label, use ButtonPendingLabel or pending`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });

  it('draws ButtonSpinner only inside the shared button pieces', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(PACKAGES_DIR, file);
      if (isButtonSpinnerHome(rel) || BUTTON_SPINNER_ALLOWED[rel] != null) continue;
      const source = withoutComments(readFileSync(file, 'utf8'));
      const m = /<ButtonSpinner\b/.exec(source);
      if (m != null) {
        offenders.push(`${rel}:${String(lineOf(source, m.index))} use ButtonPendingLabel`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('detects a progress label swap', () => {
    expect(
      "{mutation.isPending ? t('common.saving') : t('common.save')}".match(PENDING_LABEL),
    ).not.toBeNull();
    expect("label={loading ? t('a') : t('b')}".match(PENDING_LABEL)).not.toBeNull();
    expect("{open ? t('common.close') : t('common.open')}".match(PENDING_LABEL)).toBeNull();
  });

  it('keeps every allowlist entry in use', () => {
    const stale: string[] = [];
    for (const rel of Object.keys(SPINNER_ALLOWED)) {
      const source = readFileSync(path.join(PACKAGES_DIR, rel), 'utf8');
      if (!/<Spinner\b/.test(source)) stale.push(rel);
    }
    for (const rel of Object.keys(PENDING_TEXT_ALLOWED)) {
      const source = readFileSync(path.join(PACKAGES_DIR, rel), 'utf8');
      if (source.match(PENDING_LABEL) == null) stale.push(rel);
    }
    for (const rel of Object.keys(BUTTON_SPINNER_ALLOWED)) {
      const source = withoutComments(readFileSync(path.join(PACKAGES_DIR, rel), 'utf8'));
      if (!/<ButtonSpinner\b/.test(source)) stale.push(rel);
    }
    for (const rel of Object.keys(SUCCESS_TEXT_ALLOWED)) {
      const source = withoutComments(readFileSync(path.join(PACKAGES_DIR, rel), 'utf8'));
      if (coloredText(source, 'text-success', ['p', 'span']).length === 0) stale.push(rel);
    }
    for (const rel of Object.keys(WARNING_TEXT_ALLOWED)) {
      const source = withoutComments(readFileSync(path.join(PACKAGES_DIR, rel), 'utf8'));
      if (coloredText(source, 'text-warning-text', ['p']).length === 0) stale.push(rel);
    }
    for (const rel of Object.keys(BOX_ALLOWED)) {
      const source = withoutComments(readFileSync(path.join(PACKAGES_DIR, rel), 'utf8'));
      if ([...source.matchAll(BOX)].length === 0) stale.push(rel);
    }
    expect(stale).toEqual([]);
  });
});
