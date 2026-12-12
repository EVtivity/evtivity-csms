// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One field error, save error and field row per app (owner decision 5 of the
// UI consolidation). This scans the CSMS and portal source outside
// `components/ui` and fails on:
// - error-text: a `<p>` with `text-destructive` (use `FieldError` under a
//   field, `SaveError` for a failed save or action);
// - invalid-border: a `border-destructive` class (use `invalid` on the control,
//   or `FormField` with `error`);
// - field-row: a `Label` as the first child of a div whose class (a string or
//   the literals of a `cn(...)` call) holds `space-y-*`, or `grid` with
//   `gap-*` and no `grid-cols-*`, with any layout classes beside them
//   (`md:col-span-2`, `sm:max-w-sm`; use `FormField className=...`);
// - wrapped-choice: a `Label` wrapped around a `Checkbox` or `Radio` (use
//   `CheckboxField` or `RadioField`, the control named by its id).
// Out of scope: `text-destructive` on a `span` or `div`. These are status
// texts (a failed count in a table, a load error with Retry, a summary of a
// closed disclosure, the required asterisk), not error lines under a field.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');
const FRONTEND_SRC = ['csms/src', 'portal/src'];

type Check = 'error-text' | 'invalid-border' | 'field-row' | 'wrapped-choice';

/** Files that keep a form for good, by check, with the reason. */
const ALLOWED: Record<string, { checks: Check[]; reason: string }> = {
  'csms/src/components/saved-message.tsx': {
    checks: ['error-text'],
    reason: 'StatusMessage, the shared result line (tone error)',
  },
  'portal/src/components/saved-message.tsx': {
    checks: ['error-text'],
    reason: 'StatusMessage, the shared result line (tone error)',
  },
  'portal/src/components/account/AccountDataActions.tsx': {
    checks: ['error-text'],
    reason: 'the account delete blockers heading over its list',
  },
  'portal/src/pages/ChargerLanding.tsx': {
    checks: ['error-text'],
    reason: 'the reserved connector status line, not an error',
  },
  'csms/src/components/ai/AttachmentPicker.tsx': {
    checks: ['invalid-border'],
    reason: 'an attachment tile that failed to upload, not a field',
  },
  'csms/src/components/ai/MessageList.tsx': {
    checks: ['error-text'],
    reason: 'the error of an AI chat message, with its icon in the message type',
  },
  'csms/src/components/layout/LiveOcppCommands.tsx': {
    checks: ['error-text'],
    reason: 'the live OCPP log panel states in its text-xs log type',
  },
  'csms/src/components/layout/SiteLayout3D.tsx': {
    checks: ['error-text', 'invalid-border'],
    reason: 'a notice floating on the 3D canvas',
  },
  'csms/src/components/layout/StationCard.tsx': {
    checks: ['invalid-border'],
    reason: 'the faulted tone border of a station card, not an invalid field',
  },
  'csms/src/components/site-multi-picker.tsx': {
    checks: ['invalid-border'],
    reason: 'the picks box of the multi-site picker, a control of its own',
  },
  'csms/src/components/user/UserAccessField.tsx': {
    checks: ['invalid-border'],
    reason: 'the picks box of the fleet picker of a fleet user, a control of its own',
  },
  'csms/src/components/StationLocalAuthList.tsx': {
    checks: ['wrapped-choice'],
    reason:
      'a selectable token row of the add list (hover, border, two text lines), not a form field',
  },
  'csms/src/components/invoice-template/PageNumberField.tsx': {
    checks: ['wrapped-choice'],
    reason: 'a bordered radio card per page number position; the CSMS has no radio card component',
  },
};

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...listSources(full));
    } else if (entry.name.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

/** A stacked field row: `space-y-*`, or `grid` with `gap-*` and no columns. */
function isFieldRowClass(classes: string): boolean {
  const tokens = classes.split(/\s+/).filter(Boolean);
  if (tokens.some((t) => /(^|:)grid-cols-/.test(t))) return false;
  if (tokens.some((t) => /^space-y-[0-9.]+$/.test(t))) return true;
  return tokens.includes('grid') && tokens.some((t) => /^gap-[0-9.]+$/.test(t));
}

/** The checks a source fails, as `<check>:<line>`. */
export function fieldErrorProblems(source: string): string[] {
  const out: string[] = [];
  const line = (index: number): string => String(source.slice(0, index).split('\n').length);
  for (const m of source.matchAll(/<p\b[^>]*?\btext-destructive\b/g)) {
    out.push(`error-text:${line(m.index)}`);
  }
  for (const m of source.matchAll(/['"`][^'"`\n]*\bborder-destructive\b[^'"`\n]*['"`]/g)) {
    out.push(`invalid-border:${line(m.index)}`);
  }
  for (const m of source.matchAll(/<div className=(?:"([^"]*)"|\{cn\(([^)]*)\)\})>\s*<Label\b/g)) {
    const classes = m[1] ?? (m[2] ?? '').match(/['"`][^'"`]*['"`]/g)?.join(' ') ?? '';
    if (isFieldRowClass(classes.replace(/['"`]/g, ' '))) out.push(`field-row:${line(m.index)}`);
  }
  for (const m of source.matchAll(/<Label\b[^>]*>\s*<(?:Checkbox|Radio)\b/g)) {
    out.push(`wrapped-choice:${line(m.index)}`);
  }
  return out;
}

const FILES = FRONTEND_SRC.flatMap((src) =>
  listSources(path.join(PACKAGES_DIR, src)).map((full) => path.relative(PACKAGES_DIR, full)),
);

function problemsOf(file: string): string[] {
  return fieldErrorProblems(readFileSync(path.join(PACKAGES_DIR, file), 'utf8'));
}

function offenders(): string[] {
  const found: string[] = [];
  for (const file of FILES) {
    if (file.includes('/components/ui/')) continue;
    const allowed: Check[] = ALLOWED[file]?.checks ?? [];
    for (const problem of problemsOf(file)) {
      if (!allowed.some((check) => problem.startsWith(`${check}:`))) {
        found.push(`${file}:${problem}`);
      }
    }
  }
  return found.sort();
}

describe('field error guard', () => {
  it('scans both apps', () => {
    expect(FILES).toContain('csms/src/pages/SiteCreate.tsx');
    expect(FILES).toContain('portal/src/pages/Login.tsx');
  });

  it('draws field errors, save errors, invalid borders and field rows with the shared components', () => {
    expect(offenders()).toEqual([]);
  });

  it('lists only files that exist and still need the move', () => {
    const stale = Object.keys(ALLOWED).filter(
      (file) => !FILES.includes(file) || problemsOf(file).length === 0,
    );
    expect(stale).toEqual([]);
  });

  it('detects an error line, an invalid border, a field row and a wrapped choice', () => {
    expect(fieldErrorProblems('<p className="text-sm text-destructive">x</p>')).toEqual([
      'error-text:1',
    ]);
    expect(fieldErrorProblems("className={bad ? 'border-destructive' : ''}")).toEqual([
      'invalid-border:1',
    ]);
    expect(
      fieldErrorProblems('<div className="grid gap-2">\n  <Label htmlFor="x">X</Label>'),
    ).toEqual(['field-row:1']);
    expect(
      fieldErrorProblems(
        '<div className="space-y-2 md:col-span-2">\n  <Label htmlFor="x">X</Label>',
      ),
    ).toEqual(['field-row:1']);
    expect(
      fieldErrorProblems('<div className="grid min-w-0 gap-2">\n  <Label className="leading-6">'),
    ).toEqual(['field-row:1']);
    expect(
      fieldErrorProblems("<div className={cn('space-y-2', wide && 'sm:col-span-2')}>\n<Label>"),
    ).toEqual(['field-row:1']);
    expect(
      fieldErrorProblems(
        '<div className="grid grid-cols-2 gap-4">\n  <Label htmlFor="x">X</Label>',
      ),
    ).toEqual([]);
    expect(fieldErrorProblems('<Label className="font-normal">\n  <Checkbox checked />')).toEqual([
      'wrapped-choice:1',
    ]);
    expect(fieldErrorProblems('<Label htmlFor="r">\n<Radio id="r" />')).toEqual([
      'wrapped-choice:1',
    ]);
    expect(fieldErrorProblems('<FieldError>x</FieldError><Input invalid />')).toEqual([]);
  });

  it('gives every allowed file a reason', () => {
    for (const entry of Object.values(ALLOWED)) expect(entry.reason).not.toBe('');
  });
});
