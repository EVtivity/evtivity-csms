// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ilike, or, sql, type SQL } from 'drizzle-orm';
import { sites } from '@evtivity/database';
import { containsPattern } from './like-pattern.js';

/**
 * The site list search, shared by the list and its CSV export: the text,
 * taken literally, anywhere in the id, name, address, city, state, postal
 * code or country, or in the Location the list shows (`City, State,
 * Country`, so "Springs, NY" matches).
 */
export function siteSearchCondition(search: string): SQL {
  const pattern = containsPattern(search);
  return or(
    ilike(sites.id, pattern),
    ilike(sites.name, pattern),
    ilike(sites.address, pattern),
    ilike(sites.city, pattern),
    ilike(sites.state, pattern),
    ilike(sites.postalCode, pattern),
    ilike(sites.country, pattern),
    sql`concat_ws(', ', ${sites.city}, ${sites.state}, ${sites.country}) ILIKE ${pattern}`,
  ) as SQL;
}
