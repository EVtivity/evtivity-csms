// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

/**
 * Every ID in a Details card is `CopyableId` (owner decision 14 of the UI
 * consolidation). `IdText` stays only in the label and value lists outside
 * Details cards named in `ID_TEXT_FILES`; `CopyableId` has one style (no
 * `variant`).
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Files that may render `IdText`, with the reason. Keep this list short. */
const ID_TEXT_FILES: Record<string, string> = {
  'components/settings/PaymentTerminalSettings.tsx': 'webhook URL in a settings card',
  'components/settings/BusDepotSystemsSettings.tsx': 'connection URL and subprotocol in settings',
  'components/audit/AuditEntryDialog.tsx': 'entity ID in the audit entry dialog',
  'components/station/StationWebPaymentsCard.tsx': 'dynamic QR code URL template in its card',
};

function relative(path: string): string {
  return path.replace(/^(\.\.\/)+/, '');
}

/** The checks a source fails, as `<check>:<line>`. */
export function copyableIdProblems(source: string, allowIdText: boolean): string[] {
  const out: string[] = [];
  const line = (index: number): string => String(source.slice(0, index).split('\n').length);
  if (!allowIdText) {
    for (const m of source.matchAll(/<IdText\b/g)) out.push(`id-text:${line(m.index)}`);
  }
  for (const m of source.matchAll(/<CopyableId\b[^>]*\bvariant=/g)) {
    out.push(`copyable-variant:${line(m.index)}`);
  }
  return out;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const [path, source] of Object.entries(SOURCES)) {
    const file = relative(path);
    if (file.startsWith('components/ui/')) continue;
    for (const problem of copyableIdProblems(source, ID_TEXT_FILES[file] != null)) {
      found.push(`${file}:${problem}`);
    }
  }
  return found.sort();
}

describe('copyable id guard', () => {
  it('scans the CSMS sources', () => {
    expect(Object.keys(SOURCES).map(relative)).toContain('components/copyable-id.tsx');
  });

  it('shows Details card IDs with CopyableId and keeps IdText to its lists', () => {
    expect(offenders()).toEqual([]);
  });

  it('gives CopyableId no variant', () => {
    const source = Object.entries(SOURCES).find(
      ([path]) => relative(path) === 'components/copyable-id.tsx',
    )?.[1];
    expect(source).not.toMatch(/variant/);
  });

  it('detects IdText outside its files and a CopyableId variant', () => {
    expect(copyableIdProblems('<IdText value={a} />', false)).toEqual(['id-text:1']);
    expect(copyableIdProblems('<IdText value={a} />', true)).toEqual([]);
    expect(copyableIdProblems('\n<CopyableId id={a} variant="table" />', true)).toEqual([
      'copyable-variant:2',
    ]);
  });

  it('keeps each IdText file in use', () => {
    for (const file of Object.keys(ID_TEXT_FILES)) {
      const entry = Object.entries(SOURCES).find(([path]) => relative(path) === file);
      expect(entry, `${file} no longer exists`).toBeDefined();
      expect(entry?.[1] ?? '', `${file} no longer renders IdText`).toMatch(/<IdText\b/);
    }
  });
});
