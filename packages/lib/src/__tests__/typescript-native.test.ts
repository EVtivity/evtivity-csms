// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { nativeTsc } from '../../../../scripts/lib/typescript-native.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const rootRequire = createRequire(join(root, 'package.json'));

const packageDirs = readdirSync(join(root, 'packages')).filter((name) =>
  existsSync(join(root, 'packages', name, 'package.json')),
);
const manifests = ['package.json', ...packageDirs.map((name) => `packages/${name}/package.json`)];
const dockerfiles = [
  'docker/backend.Dockerfile.dev',
  ...packageDirs.flatMap((name) =>
    ['Dockerfile', 'Dockerfile.dev']
      .map((file) => `packages/${name}/${file}`)
      .filter((rel) => existsSync(join(root, rel))),
  ),
];
const workflows = readdirSync(join(root, '.github', 'workflows'))
  .filter((file) => file.endsWith('.yml'))
  .map((file) => `.github/workflows/${file}`);

// A command that starts `tsc` from node_modules/.bin (plain or through npx).
const BARE_TSC = /(?:^|[\s;&|(])(?:npx\s+)?tsc(?:\s|$)/;

function read(rel: string): string {
  return readFileSync(join(root, rel), 'utf8');
}

/** Each build stage of a Dockerfile as its lines, FROM included. */
function stages(text: string): string[][] {
  const out: string[][] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^FROM\s/i.test(line)) out.push([]);
    out.at(-1)?.push(line);
  }
  return out;
}

describe('TypeScript toolchain', () => {
  it('resolves the TypeScript 7 tsc launcher for builds and the E2E typecheck', () => {
    const tsc = nativeTsc();
    expect(existsSync(tsc.path)).toBe(true);
    expect(tsc.version).toMatch(/^7\./);
  });

  it('runs TypeScript 7 through scripts/tsc.mjs', () => {
    const result = spawnSync(process.execPath, [join(root, 'scripts', 'tsc.mjs'), '-v'], {
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Version 7\./);
  });

  // A shell in a symlinked folder (macOS /tmp) leaves the logical path in PWD,
  // which TypeScript 7 (Go) takes as its working directory while node_modules
  // resolve to the physical path: a cold `npm ci` prepare build then failed.
  it.skipIf(process.platform === 'win32')(
    'gives TypeScript 7 the physical working directory when PWD is a symlink',
    () => {
      const base = realpathSync(mkdtempSync(join(tmpdir(), 'tsc-pwd-')));
      try {
        const real = join(base, 'real');
        const link = join(base, 'link');
        mkdirSync(real);
        symlinkSync(real, link);
        writeFileSync(join(real, 'a.ts'), 'export const a = 1;\n');
        writeFileSync(
          join(real, 'tsconfig.json'),
          JSON.stringify({ compilerOptions: { noEmit: true, types: [] }, files: ['a.ts'] }),
        );
        const result = spawnSync(
          process.execPath,
          [join(root, 'scripts', 'tsc.mjs'), '--listFilesOnly', '-p', '.'],
          { cwd: link, env: { ...process.env, PWD: link }, encoding: 'utf8' },
        );
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(join(real, 'a.ts'));
        expect(result.stdout).not.toContain(join(link, 'a.ts'));
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('passes the physical working directory to every TypeScript 7 launch', () => {
    const launchers = ['scripts/tsc.mjs', 'scripts/typecheck-e2e.mjs', 'scripts/dev-live.mjs'];
    const missing = launchers.filter((rel) => !read(rel).includes('nativeTscEnv('));
    expect(missing).toEqual([]);
  });

  // npm writes shim files instead of links on Windows.
  it.skipIf(process.platform === 'win32')(
    'links node_modules/.bin/tsc to the TypeScript 7 compiler, not the 6.0 API package',
    () => {
      const bin = join(root, 'node_modules', '.bin', 'tsc');
      expect(realpathSync(bin)).toBe(realpathSync(nativeTsc().path));
    },
  );

  it('serves the TypeScript 6.0 API under the typescript name', () => {
    const ts = rootRequire('typescript') as { version: string; createSourceFile: unknown };
    expect(ts.version).toMatch(/^6\.0\./);
    expect(typeof ts.createSourceFile).toBe('function');
  });

  it('declares typescript only in the root package.json', () => {
    expect(packageDirs.length).toBeGreaterThan(10);
    const declaring = manifests.slice(1).filter((rel) => {
      const pkg = JSON.parse(read(rel)) as Record<string, Record<string, string>>;
      return ['dependencies', 'devDependencies', 'peerDependencies'].some(
        (key) => pkg[key]?.['typescript'] != null || pkg[key]?.['@typescript/native'] != null,
      );
    });
    expect(declaring).toEqual([]);
  });

  it('starts tsc only through scripts/tsc.mjs in package scripts, Dockerfiles and CI', () => {
    const bare: string[] = [];
    for (const rel of manifests) {
      const scripts = (JSON.parse(read(rel)) as { scripts?: Record<string, string> }).scripts ?? {};
      for (const [name, command] of Object.entries(scripts)) {
        if (BARE_TSC.test(command)) bare.push(`${rel} ${name}`);
      }
    }
    for (const rel of [...dockerfiles, ...workflows]) {
      read(rel)
        .split('\n')
        .forEach((line, i) => {
          if (/^\s*#/.test(line)) return;
          if (/(?:RUN|run:)/.test(line) && BARE_TSC.test(line))
            bare.push(`${rel}:${String(i + 1)}`);
        });
    }
    expect(bare).toEqual([]);
  });

  it('installs the root devDependencies (the compilers) in every workspace-only npm ci', () => {
    const missing = dockerfiles.flatMap((rel) =>
      read(rel)
        .split('\n')
        .map((line, i) => ({ line, at: `${rel}:${String(i + 1)}` }))
        .filter(({ line }) => /\bnpm ci\b.*--workspace[= ]/.test(line))
        .filter(
          ({ line }) => !/--omit=dev/.test(line) && !line.includes('--include-workspace-root'),
        )
        .map(({ at }) => at),
    );
    expect(missing).toEqual([]);
  });

  it('copies the launcher into every Docker stage before it builds with tsc', () => {
    const problems: string[] = [];
    for (const rel of dockerfiles) {
      for (const stage of stages(read(rel))) {
        let launcher = false;
        let resolver = false;
        for (const line of stage) {
          if (/^COPY\s+scripts\/\s/.test(line)) launcher = resolver = true;
          if (/^COPY\s+scripts\/lib\/\s/.test(line)) resolver = true;
          if (/^COPY\s+scripts\/tsc\.mjs\s/.test(line)) launcher = true;
          if (/^COPY\s+scripts\/lib\/typescript-native\.mjs\s/.test(line)) resolver = true;
          const buildsTs =
            /^RUN\s.*node scripts\/tsc\.mjs\b/.test(line) ||
            /^RUN\s.*npm run build --workspace/.test(line);
          if (buildsTs && !(launcher && resolver)) problems.push(`${rel}: ${line}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
