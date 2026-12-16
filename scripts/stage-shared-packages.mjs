#!/usr/bin/env node
// Builds the packages the CSMS release publishes to GitHub Packages
// (@evtivity/ocpp-protocol, @evtivity/load-rules) into a staging folder, ready
// for `npm publish`:
//
//   node scripts/stage-shared-packages.mjs [--out <dir>] [--dry-run]
//
// Each package is compiled with the workspace TypeScript 7 compiler (tests left
// out) into <dir>/<package>/dist, and gets a manifest whose exports point at
// the compiled files and declarations instead of the sources, its README and
// the license. --dry-run then lists what each package would carry with
// `npm pack --dry-run` and fails on a test or source file in it, or a missing
// package.json, README.md or LICENSE.md. `npm pack --dry-run` builds
// the tarball contents locally and contacts no registry; npm runs with an
// empty user config and no token in its environment. The script never
// publishes. Default <dir>: dist/shared-packages.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeTsc, nativeTscEnv } from './lib/typescript-native.mjs';
import {
  missingPackageFiles,
  publishManifestViolations,
  publishTag,
  stagedManifest,
} from './lib/shared-package-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_PACKAGES = ['ocpp-protocol', 'load-rules'];

function fail(message) {
  console.error(`stage-shared-packages: ${message}`);
  process.exit(1);
}

function run(cmd, args, cwd, env = process.env) {
  const result = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

/**
 * The environment npm runs in for the dry run: no token variable and empty
 * user and global configs, so no credential from ~/.npmrc or the global npmrc
 * can go along (security review PL-I2).
 */
function npmEnvWithoutCredentials(outDir) {
  // Two files: npm 11 refuses one file loaded as both the user and the global config.
  const emptyUser = path.join(outDir, '.npmrc-empty-user');
  const emptyGlobal = path.join(outDir, '.npmrc-empty-global');
  writeFileSync(emptyUser, '');
  writeFileSync(emptyGlobal, '');
  const env = {
    ...process.env,
    npm_config_userconfig: emptyUser,
    npm_config_globalconfig: emptyGlobal,
  };
  for (const key of Object.keys(env)) {
    if (
      /^(NODE_AUTH_TOKEN|NPM_TOKEN|GITHUB_TOKEN|GH_TOKEN)$/.test(key) ||
      /^npm_config_.*(auth|token)/i.test(key)
    ) {
      delete env[key];
    }
  }
  return env;
}

function main() {
  const args = process.argv.slice(2);
  const outArg = args.indexOf('--out');
  const outDir = path.resolve(
    outArg >= 0 ? args[outArg + 1] : path.join(ROOT, 'dist/shared-packages'),
  );
  const dryRun = args.includes('--dry-run');
  const rootVersion = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

  for (const pkg of SHARED_PACKAGES) {
    const pkgDir = path.join(ROOT, 'packages', pkg);
    const violations = publishManifestViolations(pkgDir, rootVersion);
    if (violations.length > 0) fail(`${pkg}: ${violations.join('; ')}`);

    const stage = path.join(outDir, pkg);
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(stage, { recursive: true });
    const tsc = run(
      process.execPath,
      [
        nativeTsc().path,
        '-p',
        path.join(pkgDir, 'tsconfig.publish.json'),
        '--outDir',
        path.join(stage, 'dist'),
      ],
      ROOT,
      nativeTscEnv(),
    );
    if (tsc.status !== 0) fail(`${pkg}: compile failed\n${tsc.stdout}${tsc.stderr}`);
    // tsconfig.publish.json emits the JavaScript without comments (internal
    // decision notes stay out of the tarball, security review OO-4). The
    // declarations keep their JSDoc, the API documentation of the package, so
    // a second pass emits them alone with comments.
    const types = run(
      process.execPath,
      [
        nativeTsc().path,
        '-p',
        path.join(pkgDir, 'tsconfig.publish.json'),
        '--outDir',
        path.join(stage, 'dist'),
        '--declaration',
        '--emitDeclarationOnly',
        '--removeComments',
        'false',
      ],
      ROOT,
      nativeTscEnv(),
    );
    if (types.status !== 0) {
      fail(`${pkg}: declaration build failed\n${types.stdout}${types.stderr}`);
    }

    const source = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    const manifest = stagedManifest(source, rootVersion);
    for (const target of Object.values(manifest.exports)) {
      for (const file of [target.types, target.import]) {
        if (!file.includes('*') && !existsSync(path.join(stage, file))) {
          fail(`${pkg}: export target ${file} was not built`);
        }
      }
    }
    writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    copyFileSync(path.join(ROOT, 'LICENSE.md'), path.join(stage, 'LICENSE.md'));
    // The package page on GitHub Packages shows the README of the published tarball.
    const readme = path.join(pkgDir, 'README.md');
    if (!existsSync(readme)) fail(`${pkg}: packages/${pkg}/README.md is missing`);
    copyFileSync(readme, path.join(stage, 'README.md'));

    if (!dryRun) {
      console.log(`${manifest.name}@${manifest.version} staged in ${stage}`);
      continue;
    }
    const tag = publishTag(manifest.version);
    const pub = run(
      'npm',
      ['pack', '--dry-run', '--json', '--ignore-scripts'],
      stage,
      npmEnvWithoutCredentials(outDir),
    );
    if (pub.status !== 0) fail(`${pkg}: npm pack --dry-run failed\n${pub.stderr}`);
    const [report] = JSON.parse(pub.stdout.slice(pub.stdout.indexOf('[')));
    const files = report.files.map((f) => f.path);
    const stray = files.filter((f) => f.includes('__tests__') || f.startsWith('src/'));
    if (stray.length > 0) fail(`${pkg}: the package would carry ${stray.join(', ')}`);
    const missing = missingPackageFiles(files);
    if (missing.length > 0) fail(`${pkg}: the package would not carry ${missing.join(', ')}`);
    console.log(
      `${report.id}: ${String(report.entryCount)} files, ${String(report.unpackedSize)} bytes unpacked, tag ${tag}, dry run (nothing published)`,
    );
  }
}

main();
