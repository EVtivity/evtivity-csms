// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The licence of every npm package that ships: the production dependencies of the images and of
 * the browser bundles, transitive ones too (every entry of package-lock.json that is not for
 * development only). `scripts/check-licenses.mjs` runs it, `licenses.test.ts` (lib) too.
 *
 * It reads the licence FILE of each package, not only the field of its package.json: a release of
 * apexcharts said MIT in the field and asked for a paid licence in the file. A package passes when
 * both name a licence of FREE. A package without a licence file passes on its field alone. A
 * package for another system, which npm did not install here, is read from the lockfile.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Licences that allow use, change and sale of EVtivity with nothing but a notice. */
export const FREE = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  '0BSD',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'Unlicense',
  'Zlib',
  'CC0-1.0',
  // Data and fonts, with their notice.
  'CC-BY-3.0',
  'CC-BY-4.0',
  'OFL-1.1',
  // A changed file of the package itself has to be published; EVtivity changes none.
  'MPL-2.0',
]);

const LIBVIPS =
  'LGPL-3.0: libvips, a shared library of its own that sharp loads and EVtivity does not change. Notice, licence text and source in THIRD_PARTY_NOTICES.md, which the images carry. Reviewed 2026-12-25.';

/**
 * Packages that do not pass on their own, each read by a person, by exact name. `version` is a
 * prefix: a new major is read again. Add an entry only with the owner's yes.
 */
export const REVIEWED = [
  ...[
    'sharp-libvips-darwin-arm64',
    'sharp-libvips-darwin-x64',
    'sharp-libvips-linux-arm',
    'sharp-libvips-linux-arm64',
    'sharp-libvips-linux-ppc64',
    'sharp-libvips-linux-riscv64',
    'sharp-libvips-linux-s390x',
    'sharp-libvips-linux-x64',
    'sharp-libvips-linuxmusl-arm64',
    'sharp-libvips-linuxmusl-x64',
  ].map((name) => ({ name: `@img/${name}`, version: '1.', reason: LIBVIPS })),
  ...['sharp-wasm32', 'sharp-win32-arm64', 'sharp-win32-ia32', 'sharp-win32-x64'].map((name) => ({
    name: `@img/${name}`,
    version: '0.35.',
    reason: LIBVIPS,
  })),
  {
    name: '@dicebear/styles',
    version: '10.',
    reason:
      'Each avatar style has its own licence. Avataaars, the only one EVtivity uses, is "Free for personal and commercial use", with its notice in THIRD_PARTY_NOTICES.md. Reviewed 2026-12-25.',
  },
];

/** What a licence text is, by a sentence only that licence holds. Order does not matter. */
const TEXTS = [
  ['MIT', /Permission is hereby granted, free of charge, to any person obtaining a copy/i],
  [
    'ISC',
    /Permission to use, copy, modify, and\/?(?:or)? ?distribute this software (?:and its documentation )?for any purpose/i,
  ],
  ['BSD-3-Clause', /Redistributions? (?:and use )?.{0,80}source (?:and binary|code)/i],
  ['Apache-2.0', /Apache License,?\s+Version 2\.0|apache\.org\/licenses\/LICENSE-2\.0/i],
  ['BlueOak-1.0.0', /Blue Oak Model License/i],
  ['Unlicense', /free and unencumbered software released into the public domain/i],
  ['Zlib', /This software is provided 'as-is', without any express or implied warranty/i],
  ['CC0-1.0', /CC0 1\.0 Universal/i],
  ['CC-BY-4.0', /Creative Commons Attribution 4\.0/i],
  ['OFL-1.1', /SIL OPEN FONT LICENSE Version 1\.1/i],
  ['MPL-2.0', /Mozilla Public License,? (?:Version|v\.?) ?2\.0/i],
];

/** Words that make a text something to read, whatever else it holds. MPL-2.0 itself names the GPL. */
const NOT_FREE = [
  [
    'GPL, LGPL or AGPL',
    /Everyone is permitted to copy and distribute verbatim copies of this license document/i,
  ],
  [
    'GPL, LGPL or AGPL',
    /licen[cs]ed under (?:the )?(?:terms of the )?(?:GNU )?(?:Lesser |Affero |L|A)?(?:GPL|General Public)/i,
  ],
  ['SSPL', /Server Side Public License/i],
  ['BUSL', /Business Source License/i],
  ['FSL', /Functional Source License/i],
  ['Elastic', /Elastic License/i],
  ['Commons Clause', /Commons Clause/i],
  ['CC non-commercial or share-alike', /Attribution-(?:NonCommercial|ShareAlike)|CC BY-(?:NC|SA)/i],
  [
    'paid or limited use',
    /annual revenue|commercial licen[cs]e|OEM licen[cs]e|non-?commercial use only|evaluation purposes/i,
  ],
];

const LICENCE_FILE = /^(?:un)?licen[cs]e|^copying|^copyright/i;

/** The licences a text holds, and what in it is not free. */
export function readLicenceText(text) {
  const flat = text.replace(/\s+/g, ' ');
  return {
    found: TEXTS.filter(([, pattern]) => pattern.test(flat)).map(([name]) => name),
    notFree: NOT_FREE.filter(([, pattern]) => pattern.test(flat)).map(([name]) => name),
  };
}

/** True when an SPDX expression can be met with free licences alone: any side of OR, every side of AND. */
export function isFreeExpression(field) {
  if (typeof field !== 'string') return false;
  return field
    .replace(/[()]/g, ' ')
    .split(/\sOR\s/)
    .some((side) => side.split(/\sAND\s/).every((name) => FREE.has(name.trim())));
}

function licenceTexts(dir) {
  const texts = [];
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (LICENCE_FILE.test(name) && statSync(file).isFile()) texts.push(readFileSync(file, 'utf8'));
  }
  return texts;
}

/** Every shipped package of a checkout: `{ name, version, field, installed, found, notFree, problem }`. */
export function shippedPackages(root) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const packages = [];
  const seen = new Set();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path.includes('node_modules/') || entry.link || entry.dev || entry.devOptional) continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const key = `${name}@${entry.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const dir = join(root, path);
    const installed = existsSync(join(dir, 'package.json'));
    const manifest = installed ? JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) : {};
    const old = Array.isArray(manifest.licenses) ? manifest.licenses[0]?.type : undefined;
    const field = manifest.license?.type ?? manifest.license ?? old ?? entry.license;
    const { found, notFree } = readLicenceText(installed ? licenceTexts(dir).join('\n') : '');
    let problem = null;
    // A choice between a free and another licence (MIT OR GPL) names both in its text.
    const choice = typeof field === 'string' && field.includes(' OR ') && isFreeExpression(field);
    if (notFree.length > 0 && !choice) problem = `its licence text holds: ${notFree.join(', ')}`;
    else if (field !== undefined && !isFreeExpression(field)) {
      problem = `its package.json says ${String(field)}`;
    } else if (field === undefined && found.length === 0) problem = 'it names no licence';
    packages.push({ name, version: entry.version, field, installed, found, notFree, problem });
  }
  return packages;
}

/** The entry of REVIEWED a package falls under. */
export function reviewOf({ name, version }, reviewed = REVIEWED) {
  return reviewed.find((entry) => entry.name === name && version.startsWith(entry.version));
}
