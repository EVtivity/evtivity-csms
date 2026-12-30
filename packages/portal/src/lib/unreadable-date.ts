// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * True while a `DateInput` beside the pressed button holds text that is no date: it takes the focus
 * and says so, and the caller sends nothing. For a Save button outside a form, whose fields and
 * button sit in one element with `data-date-fields`; in a form the field stops the submit itself.
 */
export function stoppedByUnreadableDate(button: HTMLElement): boolean {
  const field = button
    .closest('[data-date-fields]')
    ?.querySelector<HTMLInputElement>('[data-unreadable-date]');
  field?.focus();
  return field != null;
}
