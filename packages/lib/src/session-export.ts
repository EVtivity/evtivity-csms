// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The response header of a session export that a limit cut: `days` when
 * sessions before the default range exist, `rows` when more rows match, both
 * separated by a comma. Absent when the file holds everything the list shows.
 */
export const EXPORT_LIMITED_HEADER = 'X-Export-Limited';
