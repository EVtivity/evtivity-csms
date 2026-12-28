// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Moves the focus to the first field of a form that shows an error, which also scrolls it into
 * view: a refused save of a long form is never without a visible answer. It waits for the errors
 * to be on the page.
 */
export function focusFirstInvalid(form: Element): void {
  requestAnimationFrame(() => {
    form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  });
}

/**
 * Does this for every form of an app. A form calls `focusFirstInvalid` itself only for errors that
 * come later, in the reply of the server.
 */
export function focusFirstInvalidOnSubmit(page: Document): void {
  page.addEventListener(
    'submit',
    (e) => {
      if (e.target instanceof Element) focusFirstInvalid(e.target);
    },
    true,
  );
}
