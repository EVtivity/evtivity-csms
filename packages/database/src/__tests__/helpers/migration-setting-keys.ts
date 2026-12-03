// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Reads which settings keys the migration files insert and delete, from the SQL
// text: top-level statements and the statements of DO blocks.

const DATABASE_ROOT = resolve(import.meta.dirname, '../../..');
const MIGRATIONS_DIR = resolve(DATABASE_ROOT, 'src/migrations');

interface Token {
  kind: 'string' | 'word' | 'punct' | 'dollar';
  text: string;
}

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql.charAt(i);
    if (c === '-' && sql.charAt(i + 1) === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end + 1;
    } else if (c === "'") {
      let j = i + 1;
      let text = '';
      while (j < sql.length) {
        if (sql.charAt(j) === "'" && sql.charAt(j + 1) === "'") {
          text += "'";
          j += 2;
        } else if (sql.charAt(j) === "'") {
          break;
        } else {
          text += sql.charAt(j);
          j += 1;
        }
      }
      tokens.push({ kind: 'string', text });
      i = j + 1;
    } else if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (tag == null) {
        i += 1;
        continue;
      }
      const end = sql.indexOf(tag[0], i + tag[0].length);
      const body = sql.slice(i + tag[0].length, end === -1 ? sql.length : end);
      tokens.push({ kind: 'dollar', text: body });
      i = end === -1 ? sql.length : end + tag[0].length;
    } else if (/[A-Za-z_"]/.test(c)) {
      const word = /^"?[A-Za-z_][A-Za-z0-9_.]*"?/.exec(sql.slice(i));
      const text = word?.[0] ?? c;
      tokens.push({ kind: 'word', text: text.replaceAll('"', '').toUpperCase() });
      i += text.length;
    } else if (/\s/.test(c)) {
      i += 1;
    } else {
      tokens.push({ kind: 'punct', text: c });
      i += 1;
    }
  }
  return tokens;
}

/** The statements of a SQL text, with the bodies of `$$` blocks scanned as SQL too. */
function statements(sql: string): Token[][] {
  const out: Token[][] = [];
  let current: Token[] = [];
  for (const token of tokenize(sql)) {
    // A DO or function body is code: scan it as SQL. Other dollar strings are values.
    if (token.kind === 'dollar' && /\b(INSERT|DELETE|UPDATE)\b/i.test(token.text)) {
      out.push(...statements(token.text));
      current.push({ kind: 'string', text: '' });
      continue;
    }
    if (token.kind === 'punct' && token.text === ';') {
      if (current.length > 0) out.push(current);
      current = [];
      continue;
    }
    current.push(token);
  }
  if (current.length > 0) out.push(current);
  return out;
}

function isWord(token: Token | undefined, text: string): boolean {
  return token?.kind === 'word' && token.text === text;
}

/** The keys an `INSERT INTO settings` statement writes. */
function insertedKeys(stmt: Token[]): string[] {
  const at = stmt.findIndex(
    (t, i) => isWord(t, 'INSERT') && isWord(stmt[i + 1], 'INTO') && isWord(stmt[i + 2], 'SETTINGS'),
  );
  if (at === -1) return [];
  let i = at + 3;
  // The column list.
  if (stmt[i]?.text === '(') {
    while (i < stmt.length && stmt[i]?.text !== ')') i += 1;
    i += 1;
  }
  const keys: string[] = [];
  if (isWord(stmt[i], 'VALUES')) {
    let depth = 0;
    for (let j = i + 1; j < stmt.length; j += 1) {
      const t = stmt[j];
      if (t == null || isWord(t, 'ON')) break;
      if (t.text === '(') {
        depth += 1;
        const next = stmt[j + 1];
        if (depth === 1 && next?.kind === 'string') keys.push(next.text);
      } else if (t.text === ')') {
        depth -= 1;
      }
    }
  } else if (isWord(stmt[i], 'SELECT')) {
    const first = stmt[i + 1];
    if (first?.kind === 'string') keys.push(first.text);
  }
  return keys;
}

/** The literal keys a `DELETE FROM settings` statement removes. */
function deletedKeys(stmt: Token[]): string[] {
  const at = stmt.findIndex(
    (t, i) => isWord(t, 'DELETE') && isWord(stmt[i + 1], 'FROM') && isWord(stmt[i + 2], 'SETTINGS'),
  );
  if (at === -1) return [];
  return stmt.slice(at + 3).flatMap((t) => (t.kind === 'string' ? [t.text] : []));
}

/** The keys one migration file inserts into settings, in file order. */
export function insertedSettingKeys(sqlText: string): string[] {
  return [...new Set(statements(sqlText).flatMap(insertedKeys))];
}

export interface MigrationSettingKeys {
  /** Every key a migration inserts, with the first file that does. */
  inserted: Map<string, string>;
  /** Keys inserted by a file and deleted by the same or a later file. */
  removed: Set<string>;
}

export function migrationSettingKeys(): MigrationSettingKeys {
  const inserted = new Map<string, string>();
  const deletedAfter = new Map<string, number>();
  const insertedAt = new Map<string, number>();
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  files.forEach((file, index) => {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf-8');
    for (const stmt of statements(sql)) {
      for (const key of insertedKeys(stmt)) {
        if (!inserted.has(key)) inserted.set(key, file);
        if (!insertedAt.has(key)) insertedAt.set(key, index);
      }
      for (const key of deletedKeys(stmt)) deletedAfter.set(key, index);
    }
  });
  const removed = new Set<string>();
  for (const [key, at] of deletedAfter) {
    const first = insertedAt.get(key);
    if (first != null && at >= first) removed.add(key);
  }
  return { inserted, removed };
}

/** The keys of `defaultSettings` in seed.ts. */
export function seedDefaultSettingKeys(): string[] {
  const seed = readFileSync(resolve(DATABASE_ROOT, 'src/seed.ts'), 'utf-8');
  const start = seed.indexOf('const defaultSettings');
  const end = seed.indexOf('\n  };', start);
  const block = seed.slice(start, end);
  // Each entry sits at the block's indent, quoted or as a plain identifier.
  return [...block.matchAll(/^ {4}(?:'([^']+)'|([A-Za-z_$][\w$]*)):/gm)].flatMap((m) => {
    const key = m[1] ?? m[2];
    return key != null ? [key] : [];
  });
}

/** The keys of seed.config.default.json. */
export function seedConfigDefaultKeys(): string[] {
  const { settings } = JSON.parse(
    readFileSync(resolve(DATABASE_ROOT, 'seed.config.default.json'), 'utf-8'),
  ) as { settings: Record<string, unknown> };
  return Object.keys(settings);
}
