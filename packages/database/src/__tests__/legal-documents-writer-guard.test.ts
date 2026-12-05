// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// legal_documents and legal_document_versions have one writer,
// packages/database/src/lib/legal-documents.ts (version numbers under the
// document lock, an audit row with every change); driver_legal_acceptances
// one, packages/database/src/lib/legal-acceptances.ts. A guest's accepted
// versions (guest_sessions.legal_acceptances) are written only with the guest
// session insert. The release migration is SQL and not scanned.

const PACKAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const SKIP_DIRS = new Set(['__tests__', '__integration__', 'dist', 'generated', 'node_modules']);

const RULES: { owner: RegExp; patterns: RegExp[] }[] = [
  {
    owner: /^database\/src\/lib\/legal-documents\.ts$/,
    patterns: [
      /\.(?:insert|update|delete)\(\s*(?:legalDocuments|legalDocumentVersions|legalDocumentAuditLog)\s*\)/g,
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?(?:legal_documents|legal_document_versions|legal_document_audit_log)"?/gi,
      /\btable:\s*legalDocumentAuditLog\b/g,
    ],
  },
  {
    owner: /^database\/src\/lib\/legal-acceptances\.ts$/,
    patterns: [
      /\.(?:insert|update|delete)\(\s*driverLegalAcceptances\s*\)/g,
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?driver_legal_acceptances"?/gi,
    ],
  },
  {
    // A guest's accepted versions are written once, with the guest session
    // insert (the guest start route and the guest hold); nothing updates them.
    owner: /^$/,
    patterns: [
      /\.set\(\{[^}]*\blegalAcceptances\b/g,
      /\bUPDATE\s+"?guest_sessions"?\s+SET[^;`]*\blegal_acceptances\b/gi,
    ],
  },
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...sourceFiles(join(dir, entry.name)));
    } else if (/\.(?:ts|tsx|mts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function violationsIn(rel: string, text: string): string[] {
  const out: string[] = [];
  for (const rule of RULES) {
    if (rule.owner.test(rel)) continue;
    for (const pattern of rule.patterns) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) != null) {
        const line = text.slice(0, match.index).split('\n').length;
        out.push(`${rel}:${String(line)}`);
      }
    }
  }
  return out;
}

function findWrites(): string[] {
  const violations: string[] = [];
  for (const pkg of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    let files: string[];
    try {
      files = sourceFiles(join(PACKAGES_DIR, pkg.name, 'src'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    for (const file of files) {
      const rel = relative(PACKAGES_DIR, file).split(sep).join('/');
      violations.push(...violationsIn(rel, readFileSync(file, 'utf8')));
    }
  }
  return violations;
}

describe('legal documents writer guard', () => {
  it('writes the legal tables only in their writer modules', () => {
    expect(findWrites()).toEqual([]);
  });

  it('finds a write outside the writers', () => {
    expect(
      violationsIn('api/src/routes/x.ts', 'await tx.insert(legalDocumentVersions).values({});'),
    ).toHaveLength(1);
    expect(
      violationsIn('api/src/routes/x.ts', 'UPDATE legal_documents SET requirement = $1'),
    ).toHaveLength(1);
    expect(
      violationsIn('api/src/routes/x.ts', 'await db.update(driverLegalAcceptances).set({})'),
    ).toHaveLength(1);
    expect(
      violationsIn('api/src/routes/x.ts', '{ table: legalDocumentAuditLog, idColumn: "x" }'),
    ).toHaveLength(1);
    expect(
      violationsIn(
        'api/src/routes/portal/guest.ts',
        'await db.update(guestSessions).set({ status: "x", legalAcceptances: [] })',
      ),
    ).toHaveLength(1);
    expect(
      violationsIn(
        'payments/src/x.ts',
        'UPDATE guest_sessions SET legal_acceptances = $1 WHERE id = $2',
      ),
    ).toHaveLength(1);
    expect(
      violationsIn(
        'payments/src/guest-payments.ts',
        'await db.insert(guestSessions).values({ legalAcceptances })',
      ),
    ).toEqual([]);
  });

  it('lets each writer write its own tables only', () => {
    expect(
      violationsIn('database/src/lib/legal-documents.ts', 'await tx.insert(legalDocumentVersions)'),
    ).toEqual([]);
    expect(
      violationsIn(
        'database/src/lib/legal-documents.ts',
        'await tx.insert(driverLegalAcceptances)',
      ),
    ).toHaveLength(1);
    expect(
      violationsIn('database/src/lib/legal-acceptances.ts', 'await tx.update(legalDocuments)'),
    ).toHaveLength(1);
  });
});
