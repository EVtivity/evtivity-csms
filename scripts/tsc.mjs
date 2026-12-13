#!/usr/bin/env node
// Runs the workspace's TypeScript 7 compiler with the given arguments:
//
//   node scripts/tsc.mjs -b
//
// Every build and typecheck goes through here instead of `tsc` from
// node_modules/.bin, which npm can link to the TypeScript 6 compiler that the
// `typescript` (TypeScript 6.0 API) package installs beside it.
import { spawnSync } from 'node:child_process';
import { nativeTsc, nativeTscEnv } from './lib/typescript-native.mjs';

const result = spawnSync(process.execPath, [nativeTsc().path, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: nativeTscEnv(),
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
