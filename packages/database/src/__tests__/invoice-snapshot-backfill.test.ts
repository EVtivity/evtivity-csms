// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INVOICE_SNAPSHOT_BACKFILL_STATEMENTS } from '../lib/invoice-snapshot-backfill.js';

describe('invoice snapshot backfill', () => {
  it('runs the statements of the release migration block C, in order', () => {
    const migration = readFileSync(
      new URL('../migrations/0492_release_0_1_53.sql', import.meta.url),
      'utf8',
    );
    const block = migration.slice(
      migration.indexOf('-- v0.1.53 invoice templates, block C'),
      migration.indexOf('-- end of invoice templates block C'),
    );
    const statements = block.split('--> statement-breakpoint').map((statement) =>
      statement
        .trim()
        .split('\n')
        .filter(
          (line, i, lines) =>
            !(line.startsWith('--') && lines.slice(0, i).every((l) => l.startsWith('--'))),
        )
        .join('\n'),
    );
    expect(INVOICE_SNAPSHOT_BACKFILL_STATEMENTS).toEqual(statements);
  });
});
