// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Keeps the keyboard focus beside a picked item whose remove button goes away with it: on the
 * remove button of the next item, else of the one before, else on the search field that adds
 * items. Call it before the item is removed.
 */
export function focusAfterRemove(item: Element | null, fieldId: string): void {
  const beside = item?.nextElementSibling ?? item?.previousElementSibling;
  const target = beside?.querySelector('button') ?? document.getElementById(fieldId);
  target?.focus();
}
