// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Keeps the Dockerfiles in lockstep with the workspace graph. A workspace package
// that a `tsc -b` target references, or that a dev image imports at runtime, must
// be copied into the image (and built when its exports point at dist/). Otherwise
// the image fails to build (TS6053) or the service fails at import time, which only
// a full `docker compose build` shows.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../../..');
const PACKAGES = join(ROOT, 'packages');

const workspaces = readdirSync(PACKAGES).filter((d) =>
  existsSync(join(PACKAGES, d, 'package.json')),
);

function tsReferences(pkg: string): string[] {
  const file = join(PACKAGES, pkg, 'tsconfig.json');
  if (!existsSync(file)) return [];
  const config = JSON.parse(readFileSync(file, 'utf8')) as {
    references?: { path: string }[];
  };
  return (config.references ?? []).map((r) => r.path.replace(/^\.\.\//, ''));
}

function closure(roots: string[], next: (pkg: string) => string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const pkg = stack.pop();
    if (pkg == null || seen.has(pkg)) continue;
    seen.add(pkg);
    stack.push(...next(pkg));
  }
  return seen;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === '__integration__' || entry === 'generated') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

const runtimeImportCache = new Map<string, string[]>();
// Workspace packages a package imports at runtime (type-only imports excluded).
function runtimeImports(pkg: string): string[] {
  const cached = runtimeImportCache.get(pkg);
  if (cached != null) return cached;
  const src = join(PACKAGES, pkg, 'src');
  const found = new Set<string>();
  if (existsSync(src)) {
    for (const file of sourceFiles(src)) {
      const text = readFileSync(file, 'utf8');
      const re = /^\s*(import|export)\s+(?!type\s)[^;]*?from\s+'@evtivity\/([a-z0-9-]+)/gm;
      for (const m of text.matchAll(re)) {
        const name = m[2];
        if (name != null && name !== pkg && workspaces.includes(name)) found.add(name);
      }
      for (const m of text.matchAll(/import\(\s*'@evtivity\/([a-z0-9-]+)/g)) {
        const name = m[1];
        if (name != null && name !== pkg && workspaces.includes(name)) found.add(name);
      }
    }
  }
  const result = [...found];
  runtimeImportCache.set(pkg, result);
  return result;
}

function exportsDist(pkg: string): boolean {
  const json = readFileSync(join(PACKAGES, pkg, 'package.json'), 'utf8');
  return /"default":\s*"\.\/dist\//.test(json) || /"main":\s*"dist\//.test(json);
}

interface Stage {
  copiedSources: Set<string>;
  copiedScripts: string[];
  tscTargets: string[];
  // Packages an `npx vite build` bundles without a type check (the CSMS and portal dev images).
  viteTargets: string[];
  missingBeforeTsc: string[];
  missingScripts: string[];
}

// Repo scripts (`scripts/...mjs` and their `.d.mts`) a project's sources and tests import:
// `tsc -b` type-checks the tests too, so the image needs them.
function importedScripts(pkg: string): string[] {
  const out = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== 'node_modules' && entry !== 'dist') walk(path);
      } else if (/\.tsx?$/.test(entry)) {
        for (const m of readFileSync(path, 'utf8').matchAll(
          /(?:from\s+|import\(\s*)'(?:\.\.\/)+(scripts\/[^']+)\.mjs'/g,
        )) {
          if (m[1] != null) out.add(m[1]);
        }
      }
    }
  };
  const src = join(PACKAGES, pkg, 'src');
  if (existsSync(src)) walk(src);
  return [...out].flatMap((s) => [`${s}.mjs`, `${s}.d.mts`]);
}

function scriptCopied(copied: readonly string[], file: string): boolean {
  return copied.some((c) => (c.endsWith('/') ? file.startsWith(c) : c === file));
}

// A Dockerfile's stages: what every stage's tsc -b misses, and the last stage's source COPY lines,
// tsc -b targets.
function parseLastStage(text: string): Stage {
  const stage: Stage = {
    copiedSources: new Set(),
    copiedScripts: [],
    tscTargets: [],
    viteTargets: [],
    missingBeforeTsc: [],
    missingScripts: [],
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^FROM\s/i.test(line)) {
      // A new stage starts with nothing copied; what an earlier stage missed stays missing.
      stage.copiedSources = new Set();
      stage.copiedScripts = [];
      stage.tscTargets = [];
      continue;
    }
    const scripts = /^COPY\s+(?!--from)((?:scripts\/\S*\s+)+)\S+$/.exec(line);
    if (scripts?.[1] != null) stage.copiedScripts.push(...scripts[1].trim().split(/\s+/));
    const copy = /^COPY\s+(?:--from=\S+\s+)?packages\/([a-z0-9-]+)\/\s/.exec(line);
    if (copy?.[1] != null) stage.copiedSources.add(copy[1]);
    const tsc = /^RUN\s+node scripts\/tsc\.mjs -b(?:\s+--force)?\s+(.+)$/.exec(line);
    // A workspace build script runs `tsc -b` on its package first.
    const build = /^RUN\s.*npm run build --workspace=packages\/([a-z0-9-]+)/.exec(line);
    const vite = /^RUN\s+cd packages\/([a-z0-9-]+) &&.*\bvite build\b/.exec(line);
    if (vite?.[1] != null) {
      stage.viteTargets.push(vite[1]);
      for (const pkg of [vite[1], ...runtimeImports(vite[1])]) {
        if (!stage.copiedSources.has(pkg)) stage.missingBeforeTsc.push(pkg);
      }
    }
    const targets =
      tsc?.[1] != null
        ? [...tsc[1].matchAll(/packages\/([a-z0-9-]+)/g)].map((m) => m[1] ?? '')
        : build?.[1] != null
          ? [build[1]]
          : [];
    if (targets.length > 0) {
      stage.tscTargets.push(...targets);
      for (const pkg of closure(targets, tsReferences)) {
        if (!stage.copiedSources.has(pkg)) stage.missingBeforeTsc.push(pkg);
        for (const file of importedScripts(pkg)) {
          if (!scriptCopied(stage.copiedScripts, file))
            stage.missingScripts.push(`${pkg}: ${file}`);
        }
      }
    }
  }
  return stage;
}

const BACKEND_DEV = 'docker/backend.Dockerfile.dev';
const dockerfiles = [
  BACKEND_DEV,
  ...workspaces.flatMap((pkg) =>
    ['Dockerfile', 'Dockerfile.dev']
      .map((name) => join('packages', pkg, name))
      .filter((rel) => existsSync(join(ROOT, rel))),
  ),
];
// The packages the Compose services of the shared backend dev image start.
const backendEntries = [
  ...new Set(
    [
      ...readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8').matchAll(
        /packages\/([a-z0-9-]+)\/src\/\w+\.ts/g,
      ),
    ].map((m) => m[1] ?? ''),
  ),
  'database',
];

describe('Dockerfiles and the workspace graph', () => {
  it('finds the Dockerfiles', () => {
    expect(dockerfiles.length).toBeGreaterThan(10);
  });

  it.each(dockerfiles)('%s copies every project its tsc -b targets reference', (rel) => {
    const stage = parseLastStage(readFileSync(join(ROOT, rel), 'utf8'));
    expect(stage.missingBeforeTsc).toEqual([]);
  });

  it.each(dockerfiles)('%s copies every repo script the projects it type-checks import', (rel) => {
    const stage = parseLastStage(readFileSync(join(ROOT, rel), 'utf8'));
    expect(stage.missingScripts).toEqual([]);
  });

  it.each(['csms', 'portal'])('the %s dev image bundles with vite after copying it', (pkg) => {
    const text = readFileSync(join(PACKAGES, pkg, 'Dockerfile.dev'), 'utf8');
    const beforeNginx = text.slice(0, text.lastIndexOf('FROM '));
    expect(parseLastStage(beforeNginx).viteTargets).toEqual([pkg]);
    const withoutLib = beforeNginx.replace('COPY packages/lib/ packages/lib/\n', '');
    expect(parseLastStage(withoutLib).missingBeforeTsc).toContain('lib');
  });

  it('finds the backend services of the Compose file', () => {
    expect([...backendEntries].sort()).toEqual(
      ['api', 'css', 'database', 'ocpi', 'ocpi-simulator', 'ocpp', 'worker'].sort(),
    );
  });

  it.each(backendEntries)(
    'the shared backend dev image copies and builds every package %s imports at runtime',
    (entry) => {
      const stage = parseLastStage(readFileSync(join(ROOT, BACKEND_DEV), 'utf8'));
      expect([...stage.copiedSources]).toContain(entry);
      const built = closure(stage.tscTargets, tsReferences);
      const needed = [...closure([entry], runtimeImports)].filter((p) => p !== entry);
      const notCopied = needed.filter((p) => !stage.copiedSources.has(p));
      const notBuilt = needed.filter((p) => exportsDist(p) && !built.has(p));
      expect({ notCopied, notBuilt }).toEqual({ notCopied: [], notBuilt: [] });
    },
  );
});
