// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The images of the CSMS, the portal and the migrations compile their packages with the test files,
// and hold only some of the workspace. An import of anything else passes the type check of the whole
// repo and stops the release at the build of the image.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES_DIR = path.resolve(import.meta.dirname, '../../..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** What a file imports by a fixed name. `?raw` text has a type of its own and needs no file. */
function imported(source: string): string[] {
  return [...source.matchAll(/^(?:import|export)\b[^;]*?from '([^']+)'|^import '([^']+)'/gm)]
    .map((m) => m[1] ?? m[2] ?? '')
    .filter((name) => !name.endsWith('?raw'));
}

/** The packages each image holds beside its own (the COPY lines of its Dockerfile). */
const HELD: Record<string, RegExp> = {
  // The root of lib reaches the database package: a page or its test takes the part it needs.
  csms: /^@evtivity\/(lib\/.+|load-rules|ocpp-protocol)/,
  portal: /^@evtivity\/(lib\/.+|load-rules|ocpp-protocol)/,
  lib: /^@evtivity\/(lib|load-rules|ocpp-protocol|database)/,
};

/** The imports of a file that its image cannot resolve. */
function missing(pkg: string, file: string, source: string): string[] {
  const src = path.join(PACKAGES_DIR, pkg, 'src');
  return imported(source).filter((name) => {
    if (name.startsWith('@evtivity/')) return HELD[pkg]?.test(name) !== true;
    if (!name.startsWith('.')) return false;
    const target = path.resolve(file, '..', name);
    // The image of the migrations holds the scripts too.
    if (pkg === 'lib' && target.startsWith(path.resolve(PACKAGES_DIR, '../scripts/'))) return false;
    return path.relative(src, target).startsWith('..');
  });
}

describe('the imports of the packages an image compiles', () => {
  it.each(Object.keys(HELD))('%s imports only what its image holds', (pkg) => {
    const files = sourceFiles(path.join(PACKAGES_DIR, pkg, 'src'));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.flatMap((file) =>
      missing(pkg, file, readFileSync(file, 'utf8')).map(
        (name) => `${path.relative(PACKAGES_DIR, file)} imports ${name}`,
      ),
    );
    expect(offenders).toEqual([]);
  });

  it('sees the three imports that stopped a release', () => {
    const file = path.join(PACKAGES_DIR, 'lib/src/__tests__/a.test.ts');
    const page = path.join(PACKAGES_DIR, 'csms/src/lib/__tests__/a.test.ts');
    expect(missing('csms', page, "import { signalBars } from '@evtivity/lib';")).toHaveLength(1);
    expect(missing('csms', page, "import {\n  a,\n} from '@evtivity/database';")).toHaveLength(1);
    expect(
      missing('lib', file, "import s from '../../../../schemas/a.json' with { type: 'json' };"),
    ).toHaveLength(1);
    expect(missing('csms', page, "import { b } from '@evtivity/lib/signal-grade';")).toEqual([]);
    expect(missing('csms', page, "import t from '../../../../api/src/a.ts?raw';")).toEqual([]);
  });
});
