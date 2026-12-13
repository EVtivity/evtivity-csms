// The TypeScript 7 compiler of the workspace. The root package.json installs
// it as `@typescript/native` (an alias of typescript@7), while `typescript`
// is the TypeScript 6.0 API package that typescript-eslint and the AST guard
// tests import. TypeScript 7 does not export `bin/tsc`, so the path comes from
// the package's own bin entry.

import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** Absolute path of the TypeScript 7 `tsc` launcher and its package version. */
export function nativeTsc(fromUrl = import.meta.url) {
  const require = createRequire(fromUrl);
  const pkgPath = require.resolve('@typescript/native/package.json');
  const pkg = require(pkgPath);
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tsc;
  if (typeof bin !== 'string') throw new Error(`${pkgPath} declares no tsc binary`);
  return { path: join(dirname(pkgPath), bin), version: pkg.version };
}

/**
 * Environment for a TypeScript 7 run: `env` with PWD set to the physical path
 * of the current directory. TypeScript 7 is a Go binary, and Go's os.Getwd
 * returns $PWD when it names the current directory, symlinks included. A shell
 * started in a symlinked folder (macOS /tmp or /var) leaves the logical path in
 * PWD while Node resolves node_modules to the physical one, so the compiler
 * loads one package under two paths and drops module augmentations (a cold
 * `tsc -b` lost the @fastify/jwt augmentation of fastify, TS2339 on app.jwt).
 */
export function nativeTscEnv(env = process.env) {
  return { ...env, PWD: realpathSync(process.cwd()) };
}
