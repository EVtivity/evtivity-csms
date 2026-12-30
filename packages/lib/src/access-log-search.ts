// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * How far back a search of the access logs reads when no From is chosen: from now, or from To. A
 * text search reads every entry of its time, and the API writes one per request, so it never runs
 * over the whole table by itself; with From the caller says how much to read.
 */
export const ACCESS_LOG_SEARCH_DAYS = 7;

/** The most action codes one search names (`searchActions` of `GET /v1/access-logs`). */
export const ACCESS_LOG_SEARCH_ACTIONS_MAX = 200;
