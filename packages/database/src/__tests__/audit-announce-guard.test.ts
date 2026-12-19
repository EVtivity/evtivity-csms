// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every audit row refreshes the Audit page and the History tabs. writeAudit
// announces itself; every statement that inserts audit rows directly has its
// own announceAuditChange in its function.

import { describe, expect, it } from 'vitest';
import { packageSources, unannouncedWrites } from './helpers/write-announce-scan.js';

// Seed data is written before any operator watches the lists; audit.ts is writeAudit.
const EXEMPT = new Set(['database/src/seed.ts', 'database/src/lib/audit.ts']);
const DIRECT_AUDIT_INSERT = /\.insert\(\s*\w+AuditLog\s*\)|INSERT INTO \w+_audit_log/;

describe('audit refresh notices', () => {
  it('every statement that inserts audit rows directly announces them', () => {
    const files = packageSources(EXEMPT);
    expect(files.some((file) => DIRECT_AUDIT_INSERT.test(file.text))).toBe(true);
    expect(unannouncedWrites(files, DIRECT_AUDIT_INSERT, 'announceAuditChange(')).toEqual([]);
  });
});
