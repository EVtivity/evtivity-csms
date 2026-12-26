// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => (key === 'errors.IN_USE' ? 'Still in use' : key) }),
}));
const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast }) }));

import { ApiError } from '@/lib/api';
import { MutationErrorToasts } from '../MutationErrorToasts';

afterEach(() => {
  cleanup();
  toast.mockReset();
});

function Action({ marked }: { marked: boolean }): React.JSX.Element {
  const remove = useMutation({
    ...(marked ? { meta: { errorToast: true } } : {}),
    mutationFn: () => Promise.reject(new ApiError(409, { error: 'x', code: 'IN_USE' })),
  });
  return (
    <button
      type="button"
      onClick={() => {
        remove.mutate();
      }}
    >
      {remove.isError ? 'failed' : 'remove'}
    </button>
  );
}

/** The source of the `{ ... }` or `( ... )` that opens at `start`. */
function block(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if ('{('.includes(source[i] ?? '')) depth++;
    if ('})'.includes(source[i] ?? '') && --depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
}

/** Actions marked errorToast that also show a toast of their own in onError, spread options too. */
function shownTwice(source: string): number {
  const ownToast = /onError[\s\S]*?\btoast\(/;
  return [...source.matchAll(/useMutation(?:<[^(]*>)?\(/g)].filter((m) => {
    const options = block(source, m.index + m[0].length - 1);
    if (!options.includes('errorToast: true')) return false;
    const spreads = [...options.matchAll(/^\s+\.\.\.(\w+)/gm)].map((s) => {
      const at = source.search(new RegExp(`(?:const|function) ${s[1] ?? ''}\\b`));
      return at === -1 ? '' : block(source, source.indexOf('{', at));
    });
    return [options, ...spreads].some((text) => ownToast.test(text));
  }).length;
}

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!../../**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('MutationErrorToasts', () => {
  it('is the only toast of a marked action', () => {
    const own = 'useMutation({ meta: { errorToast: true },\n onError: () => { toast({}); } })';
    expect(shownTwice(own)).toBe(1);
    const spread =
      'const shared = { onError: () => { toast({}); } };\nuseMutation({\n meta: { errorToast: true },\n ...shared,\n})';
    expect(shownTwice(spread)).toBe(1);
    expect(Object.keys(SOURCES).length).toBeGreaterThan(100);
    const twice = Object.entries(SOURCES).filter(([, source]) => shownTwice(source) > 0);
    expect(twice.map(([file]) => file)).toEqual([]);
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('shows the reason of a marked action only (marked: %s)', async (marked, toasts) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MutationErrorToasts />
        <Action marked={marked} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => {
      expect(screen.getByRole('button').textContent).toBe('failed');
    });
    expect(toast).toHaveBeenCalledTimes(toasts);
    if (marked) {
      expect(toast).toHaveBeenCalledWith({ title: 'Still in use', variant: 'destructive' });
    }
  });
});
