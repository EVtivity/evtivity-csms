// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type Column, type SQL } from 'drizzle-orm';

/** The full name as the lists show it ("Rosa Medina"), beside the matches of each name alone. */
export function fullNameMatches(firstName: Column, lastName: Column, pattern: string): SQL {
  return sql`concat_ws(' ', ${firstName}, ${lastName}) ILIKE ${pattern}`;
}
