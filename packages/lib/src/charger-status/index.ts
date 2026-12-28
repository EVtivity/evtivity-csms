// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one place for charger statuses: what a status is (`statuses.ts`), what follows from it
// (`rules.ts`), how it looks (`display.ts`) and what it is called (`labels.ts`). The same rules as database conditions are in
// `sql.ts` (`@evtivity/lib/charger-status/sql`, server only). No other file lists statuses, decides
// from them, colors or names them (`__tests__/one-place.test.ts`).

export * from './statuses.js';
export * from './rules.js';
export * from './display.js';
export * from './labels.js';
