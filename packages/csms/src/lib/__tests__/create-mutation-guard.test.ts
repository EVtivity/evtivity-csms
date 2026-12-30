// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

/**
 * A press on Create while the page of the new record still loads made a second record: the
 * request was done, so the button was active again. A POST that opens another page uses
 * `useCreateMutation` (`hooks/use-create-mutation.ts`), which stays pending until the page has
 * changed. A POST from a dialog closes the dialog (`set...Open(false)`), and its button with it.
 */

const SOURCES = import.meta.glob<string>(
  ['../../**/*.tsx', '../../../../portal/src/**/*.tsx', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

/** Files that hold back a second request in another way, with the reason. */
const ALLOWED: Record<string, string> = {
  '../../../../portal/src/pages/NewSupportCase.tsx':
    'the ref `sending` stays set after the case was created',
};

/** The text from an opening bracket (the character before `start`) to its end. */
function bracket(source: string, start: number, open: string, close: string): string {
  let end = start;
  for (let depth = 1; depth > 0 && end < source.length; end++) {
    if (source[end] === open) depth++;
    else if (source[end] === close) depth--;
  }
  return source.slice(start, end);
}

/** The functions of a file whose body holds `text`, so a call of them counts as `text`. */
function functionsWith(source: string, text: string): string[] {
  const names: string[] = [];
  const heads = /(?:function (\w+)\(|const (\w+) = (?:useCallback\()?(?:async )?\()/g;
  for (const match of source.matchAll(heads)) {
    const params = bracket(source, match.index + match[0].length, '(', ')');
    const rest = match.index + match[0].length + params.length;
    const head = /^[^{;]*?\{/.exec(source.slice(rest, rest + 200));
    const body =
      head == null
        ? source.slice(rest, source.indexOf(';', rest))
        : bracket(source, rest + head[0].length, '{', '}');
    if (body.includes(text)) names.push(match[1] ?? match[2] ?? '');
  }
  return names;
}

/** Whether the code holds `text`, or names a function of its file that does. */
function reaches(source: string, code: string, text: string): boolean {
  return (
    code.includes(text) ||
    functionsWith(source, text).some((name) => new RegExp(`\\b${name}\\b`).test(code))
  );
}

/** Whether the code closes a dialog of its file: a state that some `open={...}` reads. */
function closesDialog(source: string, code: string): boolean {
  return [...code.matchAll(/\bset(\w*Open)\(false\)/g)].some((match) => {
    const name = match[1] ?? '';
    const state = name.charAt(0).toLowerCase() + name.slice(1);
    return new RegExp(`open=\\{${state}\\}|\\{${state} &&`).test(source);
  });
}

/** How many mutations of a file post, open another page and leave their button active. */
function openCreates(source: string): number {
  let found = 0;
  for (const match of source.matchAll(/\buseMutation(?:<[^(]*>)?\(/g)) {
    const options = bracket(source, match.index + match[0].length, '(', ')');
    const done = options.slice(options.indexOf('onSuccess'));
    if (
      options.includes('onSuccess') &&
      reaches(source, options, 'api.post') &&
      reaches(source, done, 'navigate(') &&
      !closesDialog(source, done)
    ) {
      found++;
    }
  }
  return found;
}

describe('a second press on a create button', () => {
  it('is held back by every create form until its page is gone', () => {
    const offenders = Object.entries(SOURCES)
      .filter(([path, source]) => !(path in ALLOWED) && openCreates(source) > 0)
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('tells the forms apart', () => {
    const body = `({ mutationFn: () => api.post('/x', {}), onSuccess: () => { void navigate('/x/1'); } })`;
    expect(openCreates(`useMutation${body}`)).toBe(1);
    expect(openCreates(`useCreateMutation${body}`)).toBe(0);
    const closing = `useMutation${body.replace('void nav', 'setAddOpen(false); void nav')}`;
    expect(openCreates(`${closing} <Dialog open={addOpen}>`)).toBe(0);
    // It closes nothing that this page shows.
    expect(openCreates(closing)).toBe(1);
    // The request and the way to the next page in functions of their own.
    const named = `
      async function send(values: Values): Promise<Thing> { return api.post('/x', values); }
      const openThing = (id: string) => { void navigate('/x/' + id); };
      useMutation({ mutationFn: send, onSuccess: (x) => { openThing(x.id); } })`;
    expect(openCreates(named)).toBe(1);
  });

  it('keeps only files that still need an exception', () => {
    for (const path of Object.keys(ALLOWED)) {
      expect(openCreates(SOURCES[path] ?? ''), path).toBeGreaterThan(0);
    }
  });
});
