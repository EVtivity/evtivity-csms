// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A jsonb value reads back exactly as it is stored: the column of
// schema/jsonb.ts, never the drizzle one, which parses a text a second time
// ("20212345678" became a number and vanished from the invoices).

import { is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../schema/index.js';
import { settings } from '../schema/settings.js';
import { packageSources } from './helpers/write-announce-scan.js';

const VALUES: unknown[] = [
  '20212345678',
  '01067',
  'true',
  'null',
  '1e5',
  'a "quoted" text',
  '"quoted"',
  '[1]',
  '{"a":1}',
  '',
  42,
  0.5,
  true,
  false,
  { zip: '01067', n: 1 },
  ['1', 2],
];

describe('jsonb column', () => {
  it.each(VALUES.map((value) => [JSON.stringify(value), value]))(
    'keeps %s on the way out',
    (_, value) => {
      const sent = settings.value.mapToDriverValue(value) as string;
      // postgres.js parses the jsonb text once, then the column maps the result.
      expect(settings.value.mapFromDriverValue(JSON.parse(sent))).toEqual(value);
    },
  );

  it('is the column of every jsonb field', () => {
    const jsonbColumns = Object.values(schema)
      .flatMap((entry) => (is(entry, PgTable) ? getTableConfig(entry).columns : []))
      .filter((column) => /^jsonb?$/.test(column.getSQLType()));
    expect(jsonbColumns.length).toBeGreaterThan(200);
    const parsesTwice = jsonbColumns
      .filter((column) => column.mapFromDriverValue('1') !== '1')
      .map((column) => column.name);
    expect(parsesTwice).toEqual([]);
  });

  it('reads an object an early release stored inside a text as the object, and no other text', () => {
    const { payload } = schema.transactionEvents;
    const read = (value: unknown): unknown => payload.mapFromDriverValue(value);
    expect(read('{"zip":"01067"}')).toEqual({ zip: '01067' });
    expect(read('[1]')).toEqual([1]);
    for (const value of ['{"unfinished', '20212345678', 'true', { a: '1' }, null]) {
      expect(read(value)).toEqual(value);
    }
  });

  it('no source imports json or jsonb from drizzle', () => {
    const offenders = packageSources(new Set())
      .filter(({ text }) =>
        /import\s*\{[^}]*\bjsonb?\b[^}]*\}\s*from\s*'drizzle-orm\/pg-core'/.test(text),
      )
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });
});
