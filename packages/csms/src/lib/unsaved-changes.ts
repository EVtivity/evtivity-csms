// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useId } from 'react';

/**
 * Which forms on the page hold edits that a navigation would lose.
 *
 * Every `<form>` in the page body is watched through its fields, so a new form
 * needs no code: its values are read before the first edit and compared on
 * leaving, and a form typed back to its first values asks nothing. An editor
 * without a form element, and the settings forms (`useLoadedValues`), report
 * themselves with `useUnsavedChanges`.
 *
 * A navigation the page makes after a save is not leaving: from a submit (or a
 * request the form's own button sent) to the user's next action nothing asks.
 */

interface WatchedForm {
  /** The field values the form had before the user edited it, or since its last save. */
  base: string;
  edited: boolean;
  /** The values of the save under way. */
  sent: string | null;
}

const forms = new Map<HTMLFormElement, WatchedForm>();
const reported = new Set<string>();

// One order for user actions and saves.
let step = 0;
let lastAction = 0;
let lastSave = 0;
/** The form of the last action, whose save a request belongs to. */
let lastForm: HTMLFormElement | null = null;
let leavingAfterCreate = false;

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function valuesOf(form: HTMLFormElement): string {
  const fields = form.querySelectorAll<Field>('input, select, textarea');
  return JSON.stringify(
    [...fields].map((field) =>
      field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')
        ? field.checked
        : field.value,
    ),
  );
}

/** The watched form around an element: a form of the page body that is no search. */
function formOf(target: EventTarget | null): HTMLFormElement | null {
  if (!(target instanceof Element)) return null;
  const form = target.closest('form');
  if (form == null || form.closest('main') == null) return null;
  return form.getAttribute('role') === 'search' || 'keepOnLeave' in form.dataset ? null : form;
}

/** A dialog asks about the form behind it (a confirmation), so it is no other action. */
function inDialog(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest('[role="dialog"], [role="alertdialog"]') != null
  );
}

/** Reads the values before the action changes them. */
function onAction(event: Event): void {
  if (inDialog(event.target) && formOf(event.target) == null) return;
  lastAction = ++step;
  const form = formOf(event.target);
  lastForm = form;
  if (form == null) return;
  const watched = forms.get(form);
  if (watched?.edited !== true)
    forms.set(form, { base: valuesOf(form), edited: false, sent: null });
}

function onEdit(event: Event): void {
  // `data-keeps-values`: opening a group or choosing a language shows other fields and changes no value.
  if (event.target instanceof Element && event.target.closest('[data-keeps-values]') != null)
    return;
  const form = formOf(event.target);
  const watched = form == null ? undefined : forms.get(form);
  if (watched != null) watched.edited = true;
}

function saveStarted(form: HTMLFormElement | null): void {
  lastSave = ++step;
  const watched = form == null ? undefined : forms.get(form);
  if (form != null && watched != null) watched.sent = valuesOf(form);
}

function onSubmit(event: Event): void {
  saveStarted(formOf(event.target));
}

/** A request was sent (a mutation started): the save of the form last used. */
export function requestStarted(): void {
  saveStarted(lastForm);
}

/** A request succeeded: the values it sent are the saved ones. */
export function requestSucceeded(): void {
  for (const [form, watched] of forms) {
    if (watched.sent == null || valuesOf(form) !== watched.sent) continue;
    forms.set(form, { base: watched.sent, edited: false, sent: null });
  }
}

/**
 * A create that opens the page of the new record succeeded: until that page shows, nothing asks.
 * What was typed after the request was sent cannot be kept, the record exists without it.
 */
export function setLeavingAfterCreate(leaving: boolean): void {
  leavingAfterCreate = leaving;
}

/** Watches the forms of the document until the returned function runs. */
export function watchForms(): () => void {
  const listeners: Array<[string, (event: Event) => void]> = [
    ['pointerdown', onAction],
    ['focusin', onAction],
    ['keydown', onAction],
    ['click', onAction],
    ['input', onEdit],
    ['change', onEdit],
    ['click', onEdit],
    ['submit', onSubmit],
  ];
  for (const [type, listener] of listeners) document.addEventListener(type, listener, true);
  return () => {
    for (const [type, listener] of listeners) document.removeEventListener(type, listener, true);
    forms.clear();
    reported.clear();
    step = lastAction = lastSave = 0;
    lastForm = null;
    leavingAfterCreate = false;
  };
}

/**
 * Whether leaving loses edits now. `subTabOnly`: only an inner tab changes, so
 * a form in a panel that stays mounted keeps its edits.
 */
export function hasUnsavedChanges(subTabOnly = false): boolean {
  if (leavingAfterCreate || lastSave > lastAction) return false;
  for (const [form, watched] of forms) {
    if (!form.isConnected) {
      forms.delete(form);
      continue;
    }
    if (subTabOnly && form.closest('[data-keep-mounted]') != null) continue;
    if (watched.edited && valuesOf(form) !== watched.base) return true;
  }
  return !subTabOnly && reported.size > 0;
}

/** Reports unsaved edits of an editor the form watch cannot read. */
export function useUnsavedChanges(unsaved: boolean): void {
  const id = useId();
  useEffect(() => {
    if (!unsaved) return;
    reported.add(id);
    return () => {
      reported.delete(id);
    };
  }, [id, unsaved]);
}
