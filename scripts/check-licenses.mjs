#!/usr/bin/env node
// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Checks that every npm package that ships is free software (`lib/licenses.mjs`).
 *
 * Usage: node scripts/check-licenses.mjs [--list]   --list prints every package with its licence.
 * Exits 1 when a package does not pass and nobody reviewed it.
 */
import { fileURLToPath } from 'node:url';
import { reviewOf, shippedPackages } from './lib/licenses.mjs';

const packages = shippedPackages(fileURLToPath(new URL('..', import.meta.url)));
if (process.argv.includes('--list')) {
  for (const p of packages)
    console.log(`${p.name}@${p.version}\t${String(p.field)}\t${p.found.join('+') || 'no text'}`);
}
const open = packages.filter((p) => p.problem !== null);
const failed = open.filter((p) => reviewOf(p) === undefined);
for (const p of failed) console.error(`${p.name}@${p.version}: ${p.problem}`);
for (const reason of new Set(open.map((p) => reviewOf(p)?.reason)))
  if (reason !== undefined) console.log(`reviewed: ${reason}`);
console.log(
  `${packages.length} shipped packages, ${open.length - failed.length} reviewed by hand, ${failed.length} not free`,
);
if (failed.length > 0) process.exit(1);
