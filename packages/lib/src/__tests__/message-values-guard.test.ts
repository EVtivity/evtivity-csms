// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * A text such as "Reaches {{max}} at {{time}}" gets each of its values where a page shows it.
 * Without one the page shows the bare placeholder. Reads every `t('key', { ... })` of the
 * dashboard and the driver portal whose key stands in the code.
 */
const ROOT = resolve(import.meta.dirname, '../../../..');
/** `sums` finds `sums_one` and `sums_other`. */
const PLURAL = /_(zero|one|two|few|many|other)$/;

/** Texts that tell a person to write such a placeholder in a text of their own. */
const WRITTEN_BY_A_PERSON = new Set([
  'settings.emailLayoutDescription',
  'errors.EMAIL_LAYOUT_CONTENT_MISSING',
  'messages.bodyPlaceholder',
  'invoiceTemplates.customColumn.textHelp',
]);

type Texts = Map<string, string>;
function textsOf(node: unknown, path = '', out: Texts = new Map()): Texts {
  if (typeof node === 'string') out.set(path, node);
  else if (node != null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      textsOf(value, path === '' ? key : `${path}.${key}`, out);
    }
  }
  return out;
}
const valuesOf = (text: string): string[] =>
  [...text.matchAll(/\{\{-?\s*([\w.]+)[^}]*\}\}/g)].map((match) => match[1] ?? '');

/** The names an object gives, or null when they cannot be read from the code. */
function namesIn(options: ts.Expression | undefined): Set<string> | null {
  if (options == null) return new Set();
  if (!ts.isObjectLiteralExpression(options)) return null;
  const names = new Set<string>();
  for (const property of options.properties) {
    if (property.name == null || ts.isComputedPropertyName(property.name)) return null;
    const name = property.name.getText().replace(/^['"]|['"]$/g, '');
    if (name === 'replace') return null;
    names.add(name);
  }
  return names;
}

function missingValues(source: string, texts: Texts): string[] {
  const file = ts.createSourceFile(
    'x.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !/^(i18n\.)?t$/.test(node.expression.getText())) return;
    const [key, second, third] = node.arguments;
    if (key == null || !ts.isStringLiteral(key) || WRITTEN_BY_A_PERSON.has(key.text)) return;
    // `t(key, 'default', options)` has them last.
    const given = namesIn(second != null && ts.isStringLiteral(second) ? third : second);
    if (given == null) return;
    for (const name of [key.text, `${key.text}_one`, `${key.text}_other`]) {
      for (const value of valuesOf(texts.get(name) ?? '')) {
        if (!given.has(value)) found.add(`${name.replace(PLURAL, '')}: ${value}`);
      }
    }
  };
  visit(file);
  return [...found];
}

describe('the values of a text', () => {
  it('finds a value that the code does not give', () => {
    const texts: Texts = new Map([
      ['a', 'Reaches {{max}} at {{time}}'],
      ['b_one', '{{count}} of {{all}}'],
      ['b_other', '{{count}} of {{all}}'],
    ]);
    expect(missingValues("t('a', { time: x })", texts)).toEqual(['a: max']);
    expect(missingValues("t('a')", texts)).toEqual(['a: max', 'a: time']);
    expect(missingValues("t('a', { time, max: 1 }); t('a', values)", texts)).toEqual([]);
    expect(missingValues("t('b', { count: 1 })", texts)).toEqual(['b: all']);
  });

  it.each(['csms', 'portal'])('gives every value in the texts of %s', (app) => {
    const src = join(ROOT, 'packages', app, 'src');
    const texts: Texts = new Map();
    for (const locale of ['en', 'de', 'es', 'zh', 'zh-TW']) {
      const file = join(src, `i18n/locales/${locale}.json`);
      // The values of all languages: one of them may name a value alone.
      for (const [key, text] of textsOf(JSON.parse(readFileSync(file, 'utf8')))) {
        texts.set(key, `${texts.get(key) ?? ''} ${text}`);
      }
    }
    const files = globSync('**/*.{ts,tsx}', { cwd: src }).filter((f) => !f.includes('__tests__'));
    expect(files.length).toBeGreaterThan(50);
    const found = files.flatMap((file) => {
      const source = readFileSync(join(src, file), 'utf8');
      return missingValues(source, texts).map((one) => `${file}: ${one}`);
    });
    expect(found).toEqual([]);
  });
});
