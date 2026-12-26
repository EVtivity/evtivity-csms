// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Moves the focus to the first field of a form that shows an error, which also scrolls it into
 * view: a refused save of a long form is never without a visible answer. Call it in the submit
 * handler; it waits for the errors to be on the page.
 */
export function focusFirstInvalid(form: HTMLElement): void {
  requestAnimationFrame(() => {
    form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  });
}
