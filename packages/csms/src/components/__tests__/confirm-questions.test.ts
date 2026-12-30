// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A question before a deletion must not read as if it were done already ("Report deleted.").

import { expect, it } from 'vitest';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import zh from '@/i18n/locales/zh.json';

const sources = import.meta.glob<string>(['../../**/*.tsx', '!../../**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** One short sentence that ends with "deleted" and has no "will be" before it. */
const DONE = [
  { texts: en, done: /^(?!.*\b(will|is|are|be)\b)[^.?]*\b(deleted|removed|revoked)\.?$/i },
  { texts: de, done: /^(?!.*\b(wird|werden)\b)[^.?]*(gelöscht|entfernt)\.?$/i },
  { texts: es, done: /^(?!.*\bser(á|án)\b)[^.?]*\b(eliminad|quitad|revocad)[oa]s?\.?$/i },
  { texts: zh, done: /已(删除|移除|撤销)。?$/ },
  { texts: zhTW, done: /已(刪除|移除|撤銷)。?$/ },
];

/** The text keys of every confirm dialog: its title, question and buttons. */
function questionKeys(): Set<string> {
  const keys = new Set<string>();
  for (const source of Object.values(sources)) {
    for (const [, dialog = ''] of source.matchAll(/<ConfirmDialog([\s\S]*?)onConfirm=/g)) {
      for (const [, key = ''] of dialog.matchAll(/\bt\(\s*'([^']+)'/g)) keys.add(key);
    }
  }
  return keys;
}

function textOf(texts: unknown, key: string): string {
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], texts);
  return typeof value === 'string' ? value : '';
}

it('no question of a confirm dialog says that it is done', () => {
  expect(DONE[0]?.done.test('Downtime record deleted.')).toBe(true);
  const keys = questionKeys();
  expect(keys.size).toBeGreaterThan(50);
  expect(keys).toContain('reports.confirmDeleteReport');
  const wrong = DONE.flatMap(({ texts, done }) =>
    [...keys].map((key) => textOf(texts, key)).filter((text) => done.test(text)),
  );
  expect(wrong).toEqual([]);
});
