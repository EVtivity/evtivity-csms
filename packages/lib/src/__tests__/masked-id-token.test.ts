// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { maskedIdToken, maskTokenNumbers } from '../masked-id-token.js';

const PACKAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const KEYS = [
  'idToken',
  'additionalIdToken',
  'groupIdToken',
  'masterPassGroupId',
  'idTag',
  'parentIdTag',
];

describe('maskedIdToken', () => {
  it.each([
    ['04A2B3C4D5E680', '••••E680'],
    ['1234', '••••'],
    ['', '••••'],
    ['••••E680', '••••E680'],
  ])('%s becomes %s', (number, text) => {
    expect(maskedIdToken(number)).toBe(text);
    expect(maskedIdToken(maskedIdToken(number))).toBe(text);
  });
});

describe('maskTokenNumbers', () => {
  it('masks every number at any depth and nothing else', () => {
    const at = new Date();
    expect(
      maskTokenNumbers({
        idToken: { idToken: '04A2B3C4D5E680', type: 'ISO14443' },
        idTag: 'ABCDEF01',
        list: [{ parentIdTag: 'GROUP-0001' }],
        empty: { idToken: '' },
        transactionId: 'TXN-12345678',
        at,
      }),
    ).toEqual({
      idToken: { idToken: '••••E680', type: 'ISO14443' },
      idTag: '••••EF01',
      list: [{ parentIdTag: '••••0001' }],
      empty: { idToken: '' },
      transactionId: 'TXN-12345678',
      at,
    });
    for (const key of KEYS) expect(maskTokenNumbers({ [key]: '12345678' })[key]).toBe('••••5678');
  });
});

/** The text of every call that sends a notice, up to its closing bracket. */
function noticeCalls(source: string): string[] {
  const calls: string[] = [];
  for (const m of source.matchAll(/\b(?:dispatch\w*Notification|notify\w+)\(/g)) {
    let depth = 1;
    let end = m.index + m[0].length;
    while (depth > 0 && end < source.length) {
      if (source[end] === '(') depth += 1;
      if (source[end] === ')') depth -= 1;
      end += 1;
    }
    calls.push(source.slice(m.index, end));
  }
  return calls;
}

function sources(): Array<{ file: string; text: string }> {
  return readdirSync(PACKAGES_DIR, { recursive: true, encoding: 'utf8' })
    .filter((file) => /^[\w-]+\/src\/.*\.ts$/.test(file) && !/__|\/generated\//.test(file))
    .map((file) => ({ file, text: readFileSync(join(PACKAGES_DIR, file), 'utf8') }));
}

describe('notices never carry a whole token number', () => {
  it('names a number only by a variable the dispatchers mask', () => {
    const unmasked = sources().flatMap(({ file, text }) =>
      noticeCalls(text).flatMap((call) =>
        [...call.matchAll(/(\w+): [^,{\n]*\b(?:id_?[tT]oken|idTag|id_tag)\b/g)]
          .filter((m) => !KEYS.includes(m[1] ?? '') && !/maskedIdToken\(/.test(m[0]))
          .map((m) => `${file}: ${m[0]}`),
      ),
    );
    expect(unmasked).toEqual([]);
  });

  it('masks in every dispatcher that renders a notice', () => {
    const renders = sources().filter(
      ({ text }) =>
        /await renderTemplate\(/.test(text) && /export async function dispatch\w+/.test(text),
    );
    expect(renders.map((r) => r.file).sort()).toEqual([
      'lib/src/notification-dispatch.ts',
      'ocpp/src/server/notification-dispatcher.ts',
    ]);
    for (const { text } of renders) {
      const starts = [...text.matchAll(/export async function dispatch\w+/g)].map((m) => m.index);
      expect(starts.length).toBeGreaterThan(0);
      starts.forEach((start, i) => {
        expect(text.slice(start, starts[i + 1])).toContain('maskTokenNumbers(');
      });
    }
  });
});
