// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Audit rows are stored by the writers in lib/audit.ts only (writeAudit, insertAudits,
// writeAuditIn). They add what a caller forgets: the AI tool call of the change (`via_ai`), the
// redaction, the site of a station and the notice that refreshes the Audit page and the History tabs.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGES, packageSources } from './helpers/write-announce-scan.js';

const AUDIT_INSERT =
  /\.insert\(\s*(?:[\w.]+\.)?(?:\w*AuditLog|\w*[tT]able)\s*\)|INSERT INTO\s+(?:"?\w+_audit_log\b|\$\{[^}]*(?:AuditLog|[tT]able)\b)/;

/** Every file that writes audit rows itself, with the reason. */
const WRITERS: Record<string, string> = {
  'packages/database/src/lib/audit.ts': 'the writers',
  'packages/database/src/seed.ts': 'the demo history has dates of its own, and nobody watches yet',
  'scripts/lib/apply-config-settings.mjs':
    'runs with the migrations, on a plain client without the packages; its actor is the system, never an AI',
};

function scripts(): Array<{ path: string; text: string }> {
  const root = join(PACKAGES, '../scripts');
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:ts|mts|mjs|js)$/.test(name) && !/\.test\.|node_modules/.test(name))
    .map((name) => ({ path: `scripts/${name}`, text: readFileSync(join(root, name), 'utf8') }));
}

describe('audit rows', () => {
  it('are inserted by the writers in lib/audit.ts and the listed exceptions only', () => {
    const sources = packageSources(new Set()).map(({ rel, text }) => ({
      path: `packages/${rel}`,
      text,
    }));
    const found = [...sources, ...scripts()]
      .filter(({ text }) => AUDIT_INSERT.test(text))
      .map(({ path }) => path);
    expect(found.sort()).toEqual(Object.keys(WRITERS).sort());
  });

  it.each([
    'await tx.insert(supportCaseAuditLog).values({})',
    'await db.insert(schema.tokenAuditLog).values(rows)',
    'await db.insert(config.table).values(rows)',
    'sql`INSERT INTO site_audit_log (site_id) VALUES (1)`',
    'sql`INSERT INTO ${siteAuditLog} (site_id) VALUES (1)`',
  ])('the check sees %s', (code) => {
    expect(AUDIT_INSERT.test(code)).toBe(true);
  });
});
