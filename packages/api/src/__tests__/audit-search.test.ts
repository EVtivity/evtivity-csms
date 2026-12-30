// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { auditSearchCondition, type AuditSearch } from '../lib/audit-search.js';

const search: AuditSearch = {
  pattern: '%gone%',
  userIds: ['usr_1'],
  driverIds: [],
  apiKeyIds: [],
  entityIds: { station: ['sta_1'] },
};
const render = (...args: Parameters<typeof auditSearchCondition>) =>
  new PgDialect().sqlToQuery(auditSearchCondition(...args));

describe('auditSearchCondition', () => {
  it.each([
    ['station', 'station_id', 'stationId'],
    ['site', 'site_id', 'name'],
    ['fleet', 'fleet_id', 'name'],
  ] as const)('finds a deleted %s by the name in Created and in Deleted', (type, column, field) => {
    const { sql, params } = render(type, column, search);
    // Created holds the name after, Deleted before.
    expect(sql).toMatch(
      new RegExp(`before->>'${field}' ILIKE \\$\\d+ OR after->>'${field}' ILIKE`),
    );
    expect(params.filter((p) => p === '%gone%')).toHaveLength(3);
  });

  it('looks into the values of no other history', () => {
    expect(render('driver', 'driver_id', search).sql).not.toMatch(/(before|after)->>/);
  });

  it('takes a row only by a person, a label or a record that matches', () => {
    const { sql, params } = render('driver', 'driver_id', search);
    expect(sql).toBe('(actor_user_id IN ($1) OR actor_label ILIKE $2)');
    expect(params).toEqual(['usr_1', '%gone%']);
  });
});
