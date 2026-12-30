// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The request limit of the imports that take up to 10,000 parsed rows (sites, SIMs, tokens): so many
 * rows with full cells can come to about 10 MB, and the default of 1 MB answers them with 413.
 */
export const ROW_IMPORT_BODY_LIMIT = 16 * 1024 * 1024;
