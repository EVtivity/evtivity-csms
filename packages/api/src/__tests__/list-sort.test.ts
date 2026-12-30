// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { desc, sql, type SQL } from 'drizzle-orm';
import { PgDialect, pgTable, timestamp, varchar } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { defineListSort } from '../lib/list-sort.js';
import { zodSchema } from '../lib/zod-schema.js';

const things = pgTable('things', {
  id: varchar('id', { length: 30 }),
  name: varchar('name', { length: 255 }),
  createdAt: timestamp('created_at').notNull(),
});

const thingSort = defineListSort(
  { name: things.name, nameLower: sql`lower(${things.name})`, createdAt: things.createdAt },
  { tieBreaker: things.id, defaultOrder: [desc(things.createdAt), desc(things.id)] },
);

function render(order: SQL[]): string {
  return new PgDialect().sqlToQuery(sql.join(order, sql`, `)).sql;
}

describe('defineListSort', () => {
  it('keeps the default order without a sort key', () => {
    expect(render(thingSort.orderBy({}))).toBe('"things"."created_at" desc, "things"."id" desc');
    expect(render(thingSort.orderBy({ order: 'asc' }))).toBe(
      '"things"."created_at" desc, "things"."id" desc',
    );
  });

  it('sorts ascending by default, with NULLS LAST and the primary key as tie-breaker', () => {
    expect(render(thingSort.orderBy({ sort: 'name' }))).toBe(
      '"things"."name" asc nulls last, "things"."id" asc',
    );
  });

  it('sorts descending and takes SQL expressions', () => {
    expect(render(thingSort.orderBy({ sort: 'nameLower', order: 'desc' }))).toBe(
      'lower("things"."name") desc nulls last, "things"."id" desc',
    );
  });

  it('leaves NULLS LAST out for a NOT NULL column, so a plain index serves both directions', () => {
    expect(render(thingSort.orderBy({ sort: 'createdAt', order: 'desc' }))).toBe(
      '"things"."created_at" desc, "things"."id" desc',
    );
  });

  it('never puts a key it does not hold into SQL', () => {
    expect(render(thingSort.orderBy({ sort: 'name; drop table things' }))).toBe(
      '"things"."created_at" desc, "things"."id" desc',
    );
    expect(render(thingSort.orderBy({ sort: 'toString' }))).toBe(
      '"things"."created_at" desc, "things"."id" desc',
    );
  });

  it('lists a worded column in the order of its texts, and any other as before', () => {
    const worded = defineListSort(
      { name: things.name, createdAt: things.createdAt },
      { tieBreaker: things.id, defaultOrder: [desc(things.createdAt)], worded: ['name'] },
    );
    const query = new PgDialect().sqlToQuery(
      sql.join(worded.orderBy({ sort: 'name', order: 'desc', valueOrder: 'b,a' }), sql`, `),
    );
    expect(query.sql).toBe(
      `array_position(string_to_array($1, ','), ("things"."name")::text) desc nulls last, "things"."id" desc`,
    );
    expect(query.params).toEqual(['b,a']);
    expect(render(worded.orderBy({ sort: 'name' }))).toBe(
      '"things"."name" asc nulls last, "things"."id" asc',
    );
    expect(render(worded.orderBy({ sort: 'createdAt', valueOrder: 'b,a' }))).toBe(
      '"things"."created_at" asc, "things"."id" asc',
    );
  });

  it('sorts an empty text column by the text the page shows for it', () => {
    const named = defineListSort(
      { name: things.name, createdAt: things.createdAt },
      {
        tieBreaker: things.id,
        defaultOrder: [desc(things.createdAt)],
        worded: [],
        standIn: ['name'],
      },
    );
    const query = new PgDialect().sqlToQuery(
      sql.join(named.orderBy({ sort: 'name', order: 'desc', emptyText: 'Unnamed' }), sql`, `),
    );
    expect(query.sql).toBe(`coalesce(nullif("things"."name", ''), $1) desc, "things"."id" desc`);
    expect(query.params).toEqual(['Unnamed']);
    expect(render(named.orderBy({ sort: 'name' }))).toContain('nulls last');
    expect(render(named.orderBy({ sort: 'createdAt', emptyText: 'Unnamed' }))).not.toContain(
      'coalesce',
    );
    expect(z.object(named.query).parse({ emptyText: 'Unnamed' })).toEqual({ emptyText: 'Unnamed' });
    expect('emptyText' in thingSort.query).toBe(false);
  });

  it('orders by what the text depends on when that is not the column, only with the texts', () => {
    const worded = defineListSort(
      { name: things.name },
      {
        tieBreaker: things.id,
        defaultOrder: [desc(things.createdAt)],
        worded: ['name'],
        shownAs: { name: sql`lower(${things.name})` },
      },
    );
    expect(render(worded.orderBy({ sort: 'name', valueOrder: 'b,a' }))).toContain(
      'lower("things"."name")',
    );
    expect(render(worded.orderBy({ sort: 'name' }))).not.toContain('lower(');
  });

  it('takes the order of the texts only for a list with worded columns', () => {
    const worded = defineListSort(
      { name: things.name },
      { tieBreaker: things.id, defaultOrder: [desc(things.createdAt)], worded: ['name'] },
    );
    expect(z.object(worded.query).parse({ valueOrder: 'b,a' })).toEqual({ valueOrder: 'b,a' });
    expect('valueOrder' in thingSort.query).toBe(false);
  });

  it('gives the route schema an enum of the keys and of the directions', () => {
    const schema = z.object(thingSort.query);
    expect(schema.safeParse({ sort: 'createdAt', order: 'desc' }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ sort: 'id' }).success).toBe(false);
    expect(schema.safeParse({ sort: 'name', order: 'up' }).success).toBe(false);
    const json = zodSchema(schema) as { properties: Record<string, { enum?: string[] }> };
    expect(json.properties['sort']?.enum).toEqual(['name', 'nameLower', 'createdAt']);
    expect(json.properties['order']?.enum).toEqual(['asc', 'desc']);
  });
});
