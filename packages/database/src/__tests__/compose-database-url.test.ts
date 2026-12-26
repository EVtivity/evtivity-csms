// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { composeDatabaseUrl } from '../../../../scripts/lib/compose-database-url.mjs';

describe('composeDatabaseUrl', () => {
  let root: string;
  const env = (dir: string, url: string): void => {
    writeFileSync(join(dir, '.env'), `DATABASE_URL=${url}\n`);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'compose-db-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('takes the password of the local Compose database from .env', () => {
    env(root, 'postgres://evtivity:p%40ss@127.0.0.1:5433/evtivity');
    expect(composeDatabaseUrl('evtivity_test', root)).toBe(
      'postgres://evtivity:p%40ss@localhost:5433/evtivity_test',
    );
  });

  it('reads a quoted URL with a query string and Windows line ends', () => {
    writeFileSync(
      join(root, '.env'),
      'KEEP=1\r\nDATABASE_URL="postgres://evtivity:own@localhost:5433/evtivity?sslmode=disable"\r\n',
    );
    expect(composeDatabaseUrl('evtivity_test', root)).toBe(
      'postgres://evtivity:own@localhost:5433/evtivity_test',
    );
  });

  it('uses the fixed password of earlier databases without a .env', () => {
    expect(composeDatabaseUrl(undefined, root)).toBe(
      'postgres://evtivity:evtivity@localhost:5433/evtivity',
    );
  });

  // A test run drops and creates its database: it must never follow .env to another server.
  it('never follows .env to another server', () => {
    for (const url of [
      'postgres://evtivity:secret@db.example.com:5432/evtivity',
      'postgres://evtivity:secret@localhost:5434/evtivity',
      'postgres://admin:secret@localhost:5433/evtivity',
      'not a url',
    ]) {
      env(root, url);
      expect(composeDatabaseUrl('evtivity_test', root)).toBe(
        'postgres://evtivity:evtivity@localhost:5433/evtivity_test',
      );
    }
  });

  it('reads the .env of the main checkout from a worktree', () => {
    const tree = join(root, 'worktree');
    const own = join(root, 'main/.git/worktrees/tree');
    mkdirSync(tree);
    mkdirSync(own, { recursive: true });
    writeFileSync(join(tree, '.git'), `gitdir: ${own}\n`);
    writeFileSync(join(own, 'commondir'), '../..\n');
    env(join(root, 'main'), 'postgres://evtivity:main-one@localhost:5433/evtivity');
    expect(composeDatabaseUrl('evtivity', tree)).toBe(
      'postgres://evtivity:main-one@localhost:5433/evtivity',
    );
  });
});
