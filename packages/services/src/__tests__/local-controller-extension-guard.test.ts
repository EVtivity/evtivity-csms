// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard (plan 2026-12-19-lc-standard-members, safety spec, state model): whether
// a Local Controller runs the EVtivity extension has one decider,
// `localControllerExtension` in local-controller-sync.ts, and one writer of
// `local_controllers.extension` there. Every decision (the member list, a
// member move, a delegation) goes through that module's helpers. This test
// fails when backend code elsewhere reads, writes or compares the state, so no
// path can skip the member list or delegate a panel on its own reading.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

const OWNER = 'packages/services/src/local-controller-sync.ts';

/** Places that may name the column without deciding on it. */
const ALLOWED: Record<string, RegExp[]> = {
  // The column definition and its CHECK.
  'packages/database/src/schema/local-controllers.ts': [/./],
  // The controller detail reply shows the state (display only, no decision).
  'packages/api/src/routes/local-controllers.ts': [
    /^\s*extension: localControllers\.extension,$/,
    /^\s*extension: z$/,
  ],
};

/** Reading, writing or comparing the extension state, in any backend file. */
const STATE_ACCESS =
  /\.extension\s*[!=]==|localControllers\.extension|\blc\.extension\b|\bextension\s*=\s*\$\{|SELECT\s+(?:[\w.]+,\s*)*(?:lc\.)?extension\b|'(?:evtivity|standard)'\s*[!=]==/;
/** A destructured `extension` (`{ extension }`, `{ id, extension: ext }`), in any backend file. */
const DESTRUCTURED = /\{\s*(?:[\w$]+(?:\s*:\s*[\w$]+)?\s*,\s*)*extension\s*(?::\s*[\w$]+\s*)?[,}]/;
/** A file that touches Local Controller rows: any `extension` there (SQL included) is the state. */
const LOCAL_CONTROLLER_FILE = /local_controllers|\blocalControllers\b|local-controller-sync/;
const BARE = /(?:^|[^\w$-])extension\b/;

/** The line without its string literals and with no comment, so prose never counts. */
function codeOf(line: string): string {
  if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) return '';
  return line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''").replace(/\/\/.*$/, '');
}

function backendSources(): string[] {
  const out = execFileSync('git', ['ls-files', 'packages/*/src/**/*.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return out
    .split('\n')
    .filter(
      (f) =>
        f !== '' &&
        !f.includes('/__tests__/') &&
        !f.includes('/__integration__/') &&
        !f.startsWith('packages/csms/') &&
        !f.startsWith('packages/portal/'),
    );
}

function extensionStateProblems(files: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (file === OWNER) continue;
    const touchesControllers = LOCAL_CONTROLLER_FILE.test(text);
    text.split('\n').forEach((line, index) => {
      const code = codeOf(line);
      const hit =
        (code !== '' && STATE_ACCESS.test(line)) ||
        DESTRUCTURED.test(code) ||
        (touchesControllers && BARE.test(code));
      if (!hit) return;
      if (ALLOWED[file]?.some((allowed) => allowed.test(line)) === true) return;
      problems.push(`${file}:${String(index + 1)}: ${line.trim()}`);
    });
  }
  return problems;
}

describe('Local Controller extension state guard', () => {
  it('finds no read, write or comparison of the extension state outside its module', () => {
    const files: Record<string, string> = {};
    for (const file of backendSources()) files[file] = readFileSync(join(ROOT, file), 'utf8');
    expect(extensionStateProblems(files)).toEqual([]);
  });

  it('catches each way code could decide on the state elsewhere', () => {
    const cases = [
      "  if (report?.extension === 'standard') return 'not_applicable';",
      "  if (row.extension !== 'evtivity') throw refused();",
      '    .select({ extension: localControllers.extension })',
      '    SELECT lc.extension FROM local_controllers lc',
      '    SELECT station_id, extension FROM local_controllers',
      '    UPDATE local_controllers SET extension = ${value}',
      "  if ('standard' === stored) return;",
    ];
    for (const line of cases) {
      expect(extensionStateProblems({ 'packages/api/src/services/x.ts': line }), line).toHaveLength(
        1,
      );
    }
    // A bare column name in SQL on Local Controller rows, and a destructured value.
    const sqlFile = [
      '  const rows = await sql`',
      '    SELECT station_id,',
      '      extension',
      '    FROM local_controllers',
      '  `;',
    ].join('\n');
    expect(extensionStateProblems({ 'packages/api/src/services/x.ts': sqlFile })).toEqual([
      'packages/api/src/services/x.ts:3: extension',
    ]);
    for (const line of [
      '  const { extension } = row;',
      '  const { id, extension: ext } = row;',
      '  for (const { extension } of rows) {',
    ]) {
      expect(extensionStateProblems({ 'packages/ocpp/src/x.ts': line }), line).toHaveLength(1);
    }
    // Prose and other extensions are no state access.
    expect(
      extensionStateProblems({
        'packages/api/src/routes/x.ts':
          "  // runs the EVtivity extension\n  summary: 'the EVtivity extension of local_controllers',",
        'packages/ocpp/src/pki.ts': "  const extension = cert.getExtension('2.5.29.30');",
      }),
    ).toEqual([]);
    expect(
      extensionStateProblems({
        'packages/api/src/routes/local-controllers.ts':
          "          extension: localControllers.extension,\n  if (row.extension === 'standard') {",
      }),
    ).toHaveLength(1);
  });
});
