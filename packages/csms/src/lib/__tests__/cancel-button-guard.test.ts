// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * A Cancel button in the CSMS is the shared `CancelButton`
 * (`components/cancel-button.tsx`, outline with an X icon), never a hand-built
 * `<Button>` with `t('common.cancel')` anywhere in its children (a label that
 * switches to Close passes `label` to `CancelButton`). The portal counterpart lives in
 * `portal-primitives-guard.test.ts`.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

// Files that keep a hand-built Cancel for now, each with the reason.
const ALLOWED: Record<string, string> = {};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

export function handCancels(source: string): string[] {
  const line = (index: number): string => String(source.slice(0, index).split('\n').length);
  const body = '(?:(?!<\\/Button>|<Button\\b)[\\s\\S])*?';
  const pattern = new RegExp(`<Button\\b${body}t\\('common\\.cancel'\\)${body}<\\/Button>`, 'g');
  return [...source.matchAll(pattern)].map((m) => `hand-cancel:${line(m.index)}`);
}

describe('CSMS Cancel button guard', () => {
  it('scans the CSMS sources', () => {
    expect(Object.keys(SOURCES).map(relative)).toContain('components/cancel-button.tsx');
  });

  it('detects a hand-built Cancel', () => {
    expect(
      handCancels(
        '<Button variant="outline" onClick={close}>\n  {t(\'common.cancel\')}\n</Button>',
      ),
    ).toEqual(['hand-cancel:1']);
    expect(
      handCancels(
        '<Button type="button" variant="outline" onClick={close}>\n  {done ? t(\'common.close\') : t(\'common.cancel\')}\n</Button>',
      ),
    ).toEqual(['hand-cancel:1']);
    expect(handCancels('<CancelButton onClick={close} />')).toEqual([]);
    expect(
      handCancels(
        "<Button onClick={save}>{t('common.save')}</Button>\n<ConfirmDialog cancelLabel={t('common.cancel')} />",
      ),
    ).toEqual([]);
  });

  it('uses the shared CancelButton', () => {
    const found: string[] = [];
    for (const [path, source] of Object.entries(SOURCES)) {
      const file = relative(path);
      if (file.startsWith('components/ui/') || file === 'components/cancel-button.tsx') continue;
      if (ALLOWED[file] != null) continue;
      for (const problem of handCancels(source)) found.push(`${file}:${problem}`);
    }
    expect(found).toEqual([]);
  });

  it('keeps every allowlist entry in use', () => {
    const stale = Object.keys(ALLOWED).filter((file) => {
      const entry = Object.entries(SOURCES).find(([path]) => relative(path) === file);
      return entry == null || handCancels(entry[1]).length === 0;
    });
    expect(stale).toEqual([]);
  });
});
