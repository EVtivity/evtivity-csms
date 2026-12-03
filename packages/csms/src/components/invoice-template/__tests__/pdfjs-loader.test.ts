// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

import { versionedWorkerUrl } from '../pdfjs-loader';

describe('versionedWorkerUrl', () => {
  it('adds the app version, so a new release never reuses a cached worker', () => {
    expect(versionedWorkerUrl('/assets/pdf.worker.min-CIqJB0yW.mjs', '0.1.53-beta.12')).toBe(
      '/assets/pdf.worker.min-CIqJB0yW.mjs?v=0.1.53-beta.12',
    );
  });

  it('keeps a query the bundler added and encodes the version', () => {
    expect(versionedWorkerUrl('/assets/w.mjs?import', '1.0.0+a b')).toBe(
      '/assets/w.mjs?import&v=1.0.0%2Ba%20b',
    );
  });
});
