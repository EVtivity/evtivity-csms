// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

/**
 * Every write says when the server refused it. 84 mutations showed nothing:
 * an invalid CA certificate, a delete or a switch that was refused looked as if
 * the click had done nothing. A mutation has an `onError`, shows its error on
 * the page (`mutation.isError`, `mutation.error`, `useFormErrors`), or is
 * marked `meta: { errorToast: true }` (`components/MutationErrorToasts.tsx`).
 */

const SOURCES = import.meta.glob<string>(['../../**/*.{ts,tsx}', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The names of the mutations of a file that show no error. */
function silentMutations(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const silent: string[] = [];
  for (const match of code.matchAll(/const (\w+) = use(?:Create)?Mutation(?:<[^(]*>)?\(/g)) {
    const name = match[1] ?? '';
    let end = match.index + match[0].length;
    for (let depth = 1; depth > 0 && end < code.length; end++) {
      if (code[end] === '(') depth++;
      else if (code[end] === ')') depth--;
    }
    const options = code.slice(match.index, end);
    if (/onError|errorToast: true/.test(options)) continue;
    const shown = new RegExp(
      `\\b${name}\\.(?:isError|error|mutateAsync)\\b|useFormErrors\\(\\s*${name}\\b|` +
        // One of several mutations behind a shared name (`edit ? update : create`).
        `[?:] ${name}\\b|\\b${name}\\.mutate\\([^;]*onError`,
    );
    if (!shown.test(code)) silent.push(name);
  }
  return silent;
}

describe('refused writes', () => {
  it('shows the error of every mutation', () => {
    const offenders = Object.entries(SOURCES).flatMap(([path, source]) =>
      silentMutations(source).map((name) => `${path}: ${name}`),
    );
    expect(offenders).toEqual([]);
  });

  it('tells a silent mutation from one that shows its error', () => {
    const mutation = 'const save = useMutation({ mutationFn: () => api.put(x) });';
    expect(silentMutations(mutation)).toEqual(['save']);
    expect(silentMutations(`${mutation} {save.isError && <SaveError />}`)).toEqual([]);
    expect(silentMutations(`${mutation} const active = id ? save : create;`)).toEqual([]);
    expect(silentMutations('const s = useMutation({ meta: { errorToast: true } });')).toEqual([]);
    expect(silentMutations('const s = useMutation({ onError: () => {} });')).toEqual([]);
  });
});
