// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { certificateOnlyError } from '../field-checks';

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** A text area for a certificate: its placeholder, or an id that names it. */
const CERTIFICATE_FIELD =
  /<Textarea[^>]*?(?:BEGIN CERTIFICATE|id="[^"]*(?:certificate|root-ca|-pem|-chain|-cert)[^"]*")/g;

/** Checked by the firmware signature rules: exactly one certificate and nothing else. */
const CHECKED_ELSEWHERE = ['../../components/FirmwareSignatureFields.tsx'];

describe('certificate fields', () => {
  const t = ((key: string) => key) as unknown as TFunction;

  it('refuse a private key and take certificates', () => {
    const certificate = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
    expect(certificateOnlyError(t, certificate + certificate)).toBeUndefined();
    expect(certificateOnlyError(t, `${certificate}-----BEGIN PRIVATE KEY-----`)).toBe(
      'errors.CERTIFICATE_ONLY',
    );
  });

  it('say at the field that a private key does not belong there, on every page', () => {
    const fields = Object.entries(SOURCES).filter(
      ([path, text]) => text.match(CERTIFICATE_FIELD) != null && !CHECKED_ELSEWHERE.includes(path),
    );
    // The fields that are a `PemField` are checked below.
    expect(fields.length).toBeGreaterThanOrEqual(6);
    // At the field and before the request; single sign-on also takes a public key.
    const bad = fields
      .filter(
        ([, text]) =>
          (text.match(/certificateOnlyError\(t, /g) ?? []).length < 2 &&
          !text.includes('holdsPrivateKey(cert)'),
      )
      .map(([path]) => path);
    expect(bad).toEqual([]);
  });

  it('say the same in every shared PEM field that takes a certificate', () => {
    const fields = Object.entries(SOURCES).flatMap(([path, text]) => {
      const ids = [...text.matchAll(/<PemField\s+id="([^"]*)"/g)].map((m) => m[1] ?? '');
      const taking = ids.filter((id) => !id.includes('private-key')).length;
      const checks = (text.match(/certificateOnlyError\(t, /g) ?? []).length;
      return ids.length === 0 ? [] : [{ path, taking, checks }];
    });
    expect(fields.reduce((sum, f) => sum + f.taking, 0)).toBeGreaterThanOrEqual(5);
    expect(fields.filter((f) => f.checks < f.taking).map((f) => f.path)).toEqual([]);
  });
});
