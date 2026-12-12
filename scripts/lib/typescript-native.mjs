// The TypeScript 7 compiler of the workspace. The root package.json installs
// it as `@typescript/native` (an alias of typescript@7), while `typescript`
// is the TypeScript 6.0 API package that typescript-eslint and the AST guard
// tests import. TypeScript 7 does not export `bin/tsc`, so the path comes from
// the package's own bin entry.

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
