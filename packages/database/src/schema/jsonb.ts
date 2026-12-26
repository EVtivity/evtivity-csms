// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { customType } from 'drizzle-orm/pg-core';
import { tryParseJson } from '@evtivity/lib';

/**
 * The jsonb column of every table: a value reads back exactly as it was
 * stored. postgres.js already parses jsonb, and the `jsonb` of
 * drizzle-orm/pg-core parses a text a second time, so the text "01067" stayed
 * a text while "20212345678" came back as a number, "true" as a boolean and
 * "null" as null (a seller tax number of digits vanished from the invoices).
 * No `fromDriver` here: the driver's value is the value. The guard test
 * `jsonb-column.test.ts` refuses the drizzle column.
 */
export const jsonb = customType<{ data: unknown; driverData: string }>({
  dataType: () => 'jsonb',
  toDriver: (value) => JSON.stringify(value),
});

/**
 * A jsonb column that only ever holds objects and lists, in tables whose rows
 * the first releases wrote as JSON inside a text. Such a text reads back as
 * what it spells, so those tables, which can be very large, are never
 * rewritten. A text that spells no object or list reads back as it is.
 */
export const packedJsonb = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => 'jsonb',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => {
    if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value;
    const spelled = tryParseJson(value);
    return spelled !== null && typeof spelled === 'object' ? spelled : value;
  },
});
