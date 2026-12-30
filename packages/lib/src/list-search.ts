// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The longest search text of a list: what the search fields send and the list routes take. */
export const LIST_SEARCH_MAX = 200;

/** A search text cut to `LIST_SEARCH_MAX`, for a text from a link or a paste. */
export function listSearchText(text: string): string {
  // A cut through a surrogate pair would leave half a character.
  return text.slice(0, LIST_SEARCH_MAX).replace(/[\uD800-\uDBFF]$/, '');
}
