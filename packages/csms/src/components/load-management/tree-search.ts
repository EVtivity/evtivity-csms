// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Whether a name in the infrastructure tree fits the search text; an empty search fits all. */
export function matchesSearch(filter: string, name: string): boolean {
  return name.toLowerCase().includes(filter.trim().toLowerCase());
}
