// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The manifests of the two packages the CSMS release publishes to GitHub
// Packages (@evtivity/ocpp-protocol and @evtivity/load-rules), and the
// manifest scripts/stage-shared-packages.mjs publishes them with.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  missingPackageFiles,
  publishManifestViolations,
  publishTag,
  stagedManifest,
} from '../../../../scripts/lib/shared-package-guard.mjs';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const ROOT_VERSION = (
  JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }
).version;
const PACKAGES = ['ocpp-protocol', 'load-rules'];

const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('shared package manifests', () => {
  it.each(PACKAGES)('%s is ready for GitHub Packages at the CSMS version', (pkg) => {
    expect(publishManifestViolations(path.join(ROOT, 'packages', pkg), ROOT_VERSION)).toEqual([]);
  });

  // OO-4: the published JavaScript carries no source comments (internal decision
  // notes), while the declarations keep their JSDoc through a second, declaration
  // only pass of the staging script.
  it.each(PACKAGES)(
    '%s publishes JavaScript without comments and declarations with JSDoc',
    (pkg) => {
      const config = JSON.parse(
        readFileSync(path.join(ROOT, 'packages', pkg, 'tsconfig.publish.json'), 'utf8'),
      ) as { compilerOptions: Record<string, unknown> };
      expect(config.compilerOptions['removeComments']).toBe(true);
      expect(config.compilerOptions['declaration']).toBe(false);
      const stage = readFileSync(path.join(ROOT, 'scripts', 'stage-shared-packages.mjs'), 'utf8');
      expect(stage).toMatch(
        /'--declaration',\s*'--emitDeclarationOnly',\s*'--removeComments',\s*'false'/,
      );
    },
  );

  // The Local Controller validates with the same Ajv the CSMS runs: the published
  // package names the exact versions of the CSMS lockfile, never a range.
  it('pins ajv and ajv-formats to the versions of the CSMS lockfile', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(ROOT, 'packages/ocpp-protocol/package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version: string }>;
    };
    for (const dep of Object.keys(manifest.dependencies)) {
      expect(manifest.dependencies[dep], dep).toBe(lock.packages[`node_modules/${dep}`]?.version);
    }
    expect(Object.keys(manifest.dependencies).sort()).toEqual(['ajv', 'ajv-formats']);
  });

  it('fails on each field GitHub Packages or the release needs', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'publish-manifest-'));
    fixtures.push(dir);
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: '@other/Pkg',
        version: '0.0.1',
        private: true,
        dependencies: { '@evtivity/lib': '*' },
      }),
    );
    expect(publishManifestViolations(dir, '0.1.0')).toEqual([
      'name @other/Pkg is not a lowercase @evtivity package',
      'private must be false',
      'publishConfig.registry must be https://npm.pkg.github.com',
      'license must be BUSL-1.1',
      'repository.url must name the public CSMS repository',
      'files must be ["dist"]',
      'version 0.0.1 is not 0.1.0',
      'dependencies names the unpublished @evtivity/lib',
    ]);
  });

  it('publishes exports on the compiled files and declarations, without scripts or dev tools', () => {
    const source = JSON.parse(
      readFileSync(path.join(ROOT, 'packages/ocpp-protocol/package.json'), 'utf8'),
    ) as Record<string, unknown>;
    const staged = stagedManifest(source, '1.2.3');
    expect(staged.version).toBe('1.2.3');
    expect(staged.exports['.']).toEqual({ types: './dist/index.d.ts', import: './dist/index.js' });
    expect(staged.exports['./generated/*']).toEqual({
      types: './dist/generated/*.d.ts',
      import: './dist/generated/*.js',
    });
    expect(staged.dependencies).toEqual(source['dependencies']);
    expect(staged).not.toHaveProperty('scripts');
    expect(staged).not.toHaveProperty('devDependencies');
  });

  // GitHub Packages shows the README of the published tarball on the package page.
  it.each(PACKAGES)('%s has a README for its package page', (pkg) => {
    const readme = readFileSync(path.join(ROOT, 'packages', pkg, 'README.md'), 'utf8');
    expect(readme.startsWith(`# @evtivity/${pkg}\n`)).toBe(true);
  });

  it('names each required root file a packed file list misses', () => {
    const packed = ['package.json', 'README.md', 'LICENSE.md', 'dist/index.js'];
    expect(missingPackageFiles(packed)).toEqual([]);
    expect(missingPackageFiles(packed.filter((f) => f !== 'README.md'))).toEqual(['README.md']);
    expect(missingPackageFiles(['dist/index.js'])).toEqual([
      'package.json',
      'README.md',
      'LICENSE.md',
    ]);
  });

  it('tags a beta as beta and a stable release as latest, and refuses anything else', () => {
    expect(publishTag('0.1.54-beta.1')).toBe('beta');
    expect(publishTag('0.1.54')).toBe('latest');
    expect(() => publishTag('0.1.54-alpha.1')).toThrow(/not a CSMS release version/);
  });
});
