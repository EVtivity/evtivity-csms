// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isFreeExpression,
  readLicenceText,
  reviewOf,
  shippedPackages,
} from '../../../../scripts/lib/licenses.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

describe('licences of the packages that ship', () => {
  it('finds no package under a licence that is not free', () => {
    const packages = shippedPackages(root);
    expect(packages.length).toBeGreaterThan(500);
    const open = packages.filter((p) => p.problem !== null && reviewOf(p) === undefined);
    expect(open.map((p) => `${p.name}@${p.version}: ${p.problem ?? ''}`)).toEqual([]);
  });

  it('believes the licence file, not the MIT in package.json (apexcharts 5.0.0)', () => {
    const text = `Community License (Free)
      For individuals and small businesses with less than $2 million USD in annual
      revenue. OEM License: required if you are embedding it into a product.`;
    expect(readLicenceText(text).notFree).toEqual(['paid or limited use']);
  });

  it('knows the free licences, and the GPL beside the MPL that only names it', () => {
    const mit = 'Permission is hereby granted, free of charge, to any person obtaining a copy';
    expect(readLicenceText(mit)).toEqual({ found: ['MIT'], notFree: [] });
    const mpl =
      'Mozilla Public License Version 2.0 ... "Secondary License" means the GNU General Public License';
    expect(readLicenceText(mpl)).toEqual({ found: ['MPL-2.0'], notFree: [] });
    const gpl = `GNU GENERAL PUBLIC LICENSE Everyone is permitted to copy and distribute
      verbatim copies of this license document`;
    expect(readLicenceText(gpl).notFree).toEqual(['GPL, LGPL or AGPL']);
  });

  it('takes the free side of a choice and every part of a combination', () => {
    expect(isFreeExpression('(MIT OR GPL-3.0-or-later)')).toBe(true);
    expect(isFreeExpression('Apache-2.0 AND LGPL-3.0-or-later')).toBe(false);
    expect(isFreeExpression('SEE LICENSE IN LICENSE')).toBe(false);
    expect(isFreeExpression(undefined)).toBe(false);
  });

  // Version 5 is not free software: stay on 4.7.0.
  it('keeps apexcharts on its last free version', () => {
    for (const app of ['csms', 'portal']) {
      const manifest = JSON.parse(readFileSync(`${root}packages/${app}/package.json`, 'utf8')) as {
        dependencies: Record<string, string>;
      };
      expect(manifest.dependencies['apexcharts']).toBe('4.7.0');
      expect(manifest.dependencies['react-apexcharts']).toBeUndefined();
    }
  });

  it('puts the notices, libvips (LGPL-3.0) among them, into every image with npm packages', () => {
    const images = readdirSync(`${root}packages`)
      .map((name) => `${root}packages/${name}/Dockerfile`)
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file, 'utf8'))
      .filter((text) => text.includes('npm ci --omit=dev'));
    expect(images.length).toBeGreaterThanOrEqual(6);
    for (const text of images) {
      const runtime = text.slice(text.indexOf('npm ci --omit=dev'));
      expect(runtime).toContain('COPY LICENSE.md THIRD_PARTY_NOTICES.md ./');
      expect(runtime).toContain('COPY licenses/ licenses/');
    }
    const notices = readFileSync(`${root}THIRD_PARTY_NOTICES.md`, 'utf8');
    expect(notices).toContain('github.com/lovell/sharp-libvips');
    expect(existsSync(`${root}licenses/LGPL-3.0.txt`)).toBe(true);
    expect(existsSync(`${root}licenses/GPL-3.0.txt`)).toBe(true);
  });
});
