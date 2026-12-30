// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { Column, is, sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { ListSortDefinition } from '../lib/list-sort.js';
import { accessLogListSort } from '../lib/sorts/access-log-list-sort.js';

/**
 * A column whose values the page shows as texts has to sort by those texts: `worded`
 * (`api/routes.md`, "List sorting"). This guard finds such a column by its type (an enum or a
 * boolean) or by its name, so a new list cannot forget it.
 */
const NAMED_LIKE_A_CODE =
  /(status|state|type|action|source|reason|method|role|provider|kind|purpose|category|operation|outcome|phase|command|direction|priority|severity|online|result)$/i;

/** The columns that do not follow their words, and why. */
const EXCEPTIONS: Record<string, string> = {
  'accessLogListSort.method': 'the HTTP method, shown as stored',
  'authorizeAttemptListSort.tokenType': 'the OCPP type, shown as sent',
  'certificateBatchChargerListSort.result': 'by urgency',
  'certificateDeviceListSort.status': 'by urgency',
  'csrRequestListSort.source': 'the name of the provider',
  'displayMessageListSort.format': 'the OCPP value, shown as stored',
  'displayMessageListSort.priority': 'by priority',
  'displayMessageListSort.state': 'the OCPP value, shown as stored',
  'departureScheduleListSort.priority': 'a number',
  'localAuthEntryListSort.tokenType': 'the OCPP type, shown as sent',
  'maintenanceEventListSort.reason': 'free text',
  'maintenanceEventStationListSort.command': 'the OCPP command, shown as stored',
  'monitoringRuleListSort.severity': 'a number, by severity',
  'monitoringRuleListSort.type': 'the OCPP value, shown as stored',
  'ocpiSyncLogListSort.action': 'the technical name, shown as stored',
  'ocpiSyncLogListSort.direction': 'the technical name, shown as stored',
  'stationChargingProfileListSort.chargingLimitSource': 'the OCPP value, shown as stored',
  'stationVariableListSort.attributeType': 'the OCPP value, shown as stored',
  'stationVariableListSort.source': 'shown as stored',
  'supportCaseListSort.priority': 'from low to urgent',
  'tokenListSort.tokenType': 'the OCPP type, shown as sent',
};

const SORTS_DIR = new URL('../lib/sorts/', import.meta.url);

async function definitions(): Promise<[string, ListSortDefinition<string>][]> {
  const files = readdirSync(SORTS_DIR).filter((file) => file.endsWith('.ts'));
  const modules = await Promise.all(
    files.map(
      (file) =>
        import(new URL(file.replace(/\.ts$/, '.js'), SORTS_DIR).href) as Promise<
          Record<string, unknown>
        >,
    ),
  );
  return modules.flatMap((module) =>
    Object.entries(module).filter(
      (entry): entry is [string, ListSortDefinition<string>] =>
        typeof entry[1] === 'object' && entry[1] != null && 'orderBy' in entry[1],
    ),
  );
}

/** Whether the sort by this key follows the order of the texts a page sends. */
function followsTexts(definition: ListSortDefinition<string>, key: string): boolean {
  const orderBy = definition.orderBy({ sort: key, order: 'asc', valueOrder: 'b,a' });
  const query = new PgDialect().sqlToQuery(sql.join(orderBy, sql`, `));
  return query.params.includes('b,a');
}

function isCodeColumn(definition: ListSortDefinition<string>, key: string): boolean {
  if (NAMED_LIKE_A_CODE.test(key)) return true;
  const chunks = (definition.orderBy({ sort: key })[0] as SQL).queryChunks;
  return chunks.some(
    (chunk) =>
      is(chunk, Column) && (chunk.dataType === 'boolean' || (chunk.enumValues?.length ?? 0) > 0),
  );
}

describe('columns shown as texts', () => {
  it('sort by those texts in every list', async () => {
    const all = await definitions();
    expect(all.length).toBeGreaterThan(50);
    const open: string[] = [];
    const seen = new Set<string>();
    for (const [name, definition] of all) {
      for (const key of definition.keys) {
        if (!isCodeColumn(definition, key)) continue;
        const id = `${name}.${key}`;
        seen.add(id);
        if (followsTexts(definition, key) === id in EXCEPTIONS) open.push(id);
      }
      expect('valueOrder' in definition.query, name).toBe(
        definition.keys.some((key) => followsTexts(definition, key)),
      );
    }
    // A column here is either not `worded` (add it, and its texts on the page) or no longer an exception.
    expect(open).toEqual([]);
    expect(Object.keys(EXCEPTIONS).filter((id) => !seen.has(id))).toEqual([]);
  });

  it('turns the API keys of the log round and leaves the rows without one last', () => {
    const order = (direction: 'asc' | 'desc') =>
      new PgDialect().sqlToQuery(
        sql.join(accessLogListSort.orderBy({ sort: 'apiKeyName', order: direction }), sql`, `),
      ).sql;
    expect(order('asc')).toBe(
      '"access_logs"."api_key_name" asc nulls last, "access_logs"."id" asc',
    );
    expect(order('desc')).toBe(
      '"access_logs"."api_key_name" desc nulls last, "access_logs"."id" desc',
    );
  });
});
