// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Source guard of the tariff load priority: a session's tariff priority is written only by the site
// status reader and read only by the ranking functions of the rules module (in
// @evtivity/load-rules, scanned with the services source), so every
// ordering of sessions goes through sessionRank and the priority blocks.

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SERVICES_SRC = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const RULES_SRC = resolve(SERVICES_SRC, '../../load-rules/src');
const FIELD = 'tariffLoadPriority';

/** Where the field may appear: a whole file, or the named functions of a file. */
const ALLOWED: Record<string, readonly string[] | 'file'> = {
  // The type of the field.
  'load-management-model.ts': 'file',
  // The one writer: the open segment's priority, else the session's, else 5.
  'load-management-site-status.ts': 'file',
  'load-management-rules.ts': [
    'sessionRank',
    'stationPriorityBlocks',
    'withLowerAtFloor',
    // The EVSE default slots and the TxProfile demands take the session's priority as theirs.
    'defaultSlots',
    'computeEvseLimits',
    // A cut-off reserve session (an idle 1.6 connector) takes the default priority.
    'withCutOffReserve',
  ],
  // A delegated panel's sessions rank at the default priority on the controller (F57).
  'local-controller-zone.ts': ['controllerStation'],
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory())
      return entry.name === '__tests__' ? [] : sources(join(dir, entry.name));
    return entry.name.endsWith('.ts') ? [join(dir, entry.name)] : [];
  });
}

/** Each use of the field with the name of the function declaration around it. */
function uses(file: string): Array<{ fn: string | null; line: number }> {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Array<{ fn: string | null; line: number }> = [];
  const visit = (node: ts.Node, fn: string | null): void => {
    const name = ts.isFunctionDeclaration(node) && node.name != null ? node.name.text : fn;
    if (ts.isIdentifier(node) && node.text === FIELD) {
      found.push({
        fn: name,
        line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      });
    }
    node.forEachChild((child) => {
      visit(child, name);
    });
  };
  visit(source, null);
  return found;
}

describe('tariff load priority source guard', () => {
  it('reads the session tariff priority only in the ranking functions and its writer', () => {
    const outside: string[] = [];
    for (const src of [SERVICES_SRC, RULES_SRC])
      for (const file of sources(src)) {
        const base = file.slice(src.length + 1);
        const allowed = ALLOWED[base];
        for (const use of uses(file)) {
          if (allowed === 'file') continue;
          if (allowed != null && use.fn != null && allowed.includes(use.fn)) continue;
          outside.push(`${base}:${String(use.line)} (${use.fn ?? 'top level'})`);
        }
      }
    expect(outside).toEqual([]);
  });

  it('finds the uses it allows, so the guard is not empty', () => {
    const rules = uses(join(RULES_SRC, 'load-management-rules.ts')).map((u) => u.fn);
    expect(new Set(rules)).toEqual(new Set(ALLOWED['load-management-rules.ts']));
  });
});
