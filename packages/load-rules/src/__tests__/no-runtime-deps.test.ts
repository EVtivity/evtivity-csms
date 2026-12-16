// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// @evtivity/load-rules is published to GitHub Packages for the Local
// Controller, so it may carry no unpublished EVtivity code and no database,
// queue or logging library: it has no runtime dependency, its sources import
// nothing but relative files and node:crypto, and its bundle reads no file
// outside its src folder. The guard's own failure cases are tested in
// @evtivity/ocpp-protocol (no-runtime-deps.test.ts), which shares it.

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bundleInputsOutside,
  exportEntries,
  sharedPackageViolations,
} from '../../../../scripts/lib/shared-package-guard.mjs';

const PKG_DIR = path.resolve(import.meta.dirname, '../..');
const ALLOW = { allowedDeps: [], allowedNode: ['node:crypto'] };

describe('@evtivity/load-rules has no runtime dependency', () => {
  it('its manifest and sources pass the allow list', () => {
    expect(sharedPackageViolations(PKG_DIR, ALLOW)).toEqual([]);
  });

  it('exports every source module', () => {
    expect(exportEntries(PKG_DIR).length).toBe(26);
  });

  it('its bundle reads no file outside its src folder', async () => {
    expect(await bundleInputsOutside(PKG_DIR, ALLOW)).toEqual([]);
  }, 60_000);
});
