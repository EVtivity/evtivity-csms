// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider, useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import {
  createBrowserRouter,
  Link,
  Route,
  RouterProvider,
  Routes,
  useNavigate,
  useSearchParams,
} from 'react-router';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { queryClient } from '@/lib/query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { Collapsible } from '@/components/ui/collapsible';
import { leavingOf, UnsavedChangesQuestion } from '../UnsavedChangesQuestion';

const save = vi.fn<(value: string) => Promise<string>>();

/** `create`: the save makes a new record (`useCreateMutation`) and opens its page. */
type Mode = 'stay' | 'leave' | 'create' | 'create-another';

function EditPage({ mode }: { mode: Mode }): React.JSX.Element {
  const [value, setValue] = useState('first');
  const navigate = useNavigate();
  const update = useMutation({
    mutationFn: save,
    onSuccess: () => {
      if (mode === 'leave') void navigate('/list');
    },
  });
  const create = useCreateMutation<string, string>({
    mutationFn: save,
    onSuccess: () => {
      if (mode === 'create-another') return false;
      void navigate('/list');
      return true;
    },
  });
  const mutation = mode.startsWith('create') ? create : update;
  return (
    <main>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(value);
        }}
      >
        <input
          aria-label="name"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
          }}
        />
        <div data-keeps-values="">
          <input aria-label="language" defaultValue="en" />
        </div>
        <Collapsible title="more">
          <input aria-label="details" defaultValue="as stored" />
        </Collapsible>
        <button type="submit">save</button>
      </form>
      {mutation.isSuccess && <p>saved</p>}
      <Link to="/list">to the list</Link>
      <Link to="?tab=other">other tab</Link>
      <Link to="?sort=name">sort</Link>
    </main>
  );
}

function open(mode: Mode = 'stay', start = '/edit'): void {
  window.history.replaceState(null, '', start);
  const router = createBrowserRouter([
    {
      path: '*',
      element: (
        <>
          <Routes>
            <Route path="/edit" element={<EditPage mode={mode} />} />
            <Route
              path="/list"
              element={
                <>
                  <p>the list</p>
                  <Link to="/edit">edit</Link>
                </>
              }
            />
          </Routes>
          <UnsavedChangesQuestion />
        </>
      ),
    },
  ]);
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function type(value: string): void {
  const field = screen.getByLabelText('name');
  fireEvent.focusIn(field);
  fireEvent.change(field, { target: { value } });
}

const question = (): HTMLElement | null => screen.queryByText('common.unsavedChangesTitle');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('UnsavedChangesQuestion', () => {
  it('asks before a link loses edits, and keeps or drops them as answered', async () => {
    open();
    type('second');
    fireEvent.click(screen.getByText('to the list'));
    expect(await screen.findByText('common.unsavedChangesTitle')).toBeTruthy();
    fireEvent.click(screen.getByText('common.keepEditing'));
    await waitFor(() => {
      expect(question()).toBeNull();
    });
    expect(screen.getByLabelText<HTMLInputElement>('name').value).toBe('second');

    fireEvent.click(screen.getByText('to the list'));
    fireEvent.click(await screen.findByText('common.leaveWithoutSaving'));
    expect(await screen.findByText('the list')).toBeTruthy();
  });

  it('leaves with Back as answered, also after the first answer was to stay', async () => {
    open('stay', '/list');
    fireEvent.click(screen.getByText('edit'));
    await screen.findByLabelText('name');
    type('second');
    act(() => {
      window.history.back();
    });
    fireEvent.click(await screen.findByText('common.keepEditing'));
    await waitFor(() => {
      expect(question()).toBeNull();
    });
    expect(screen.getByLabelText<HTMLInputElement>('name').value).toBe('second');

    act(() => {
      window.history.back();
    });
    fireEvent.click(await screen.findByText('common.leaveWithoutSaving'));
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(question()).toBeNull();
  });

  it('asks nothing for an untouched form or one typed back to its first value', async () => {
    open();
    type('second');
    type('first');
    fireEvent.click(screen.getByText('to the list'));
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(question()).toBeNull();
  });

  it('asks nothing after a group was only opened, and asks after an edit in it', async () => {
    open();
    const more = screen.getByRole('button', { name: 'more' });
    fireEvent.pointerDown(more);
    fireEvent.click(more);
    const details = screen.getByLabelText('details');
    fireEvent.click(screen.getByText('other tab'));
    expect(question()).toBeNull();

    // A choice of what is shown is no edit either.
    const language = screen.getByLabelText('language');
    fireEvent.focusIn(language);
    fireEvent.change(language, { target: { value: 'de' } });
    fireEvent.click(screen.getByText('other tab'));
    expect(question()).toBeNull();

    fireEvent.focusIn(details);
    fireEvent.change(details, { target: { value: 'new' } });
    fireEvent.click(screen.getByText('to the list'));
    expect(await screen.findByText('common.unsavedChangesTitle')).toBeTruthy();
  });

  it('asks before another tab, not before a sort', async () => {
    open();
    type('second');
    fireEvent.click(screen.getByText('sort'));
    expect(question()).toBeNull();
    fireEvent.click(screen.getByText('other tab'));
    expect(await screen.findByText('common.unsavedChangesTitle')).toBeTruthy();
  });

  it('lets the page leave after its own save', async () => {
    save.mockResolvedValue('ok');
    open('leave');
    type('second');
    fireEvent.click(screen.getByText('save'));
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(question()).toBeNull();
  });

  it('lets the page leave after a double click on save (browser test 2026-12-24, E1)', async () => {
    let finish: (value: string) => void = () => {};
    save.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    open('leave');
    type('second');
    fireEvent.click(screen.getByText('save'));
    // The second click lands while the save is under way.
    fireEvent.pointerDown(screen.getByText('save'));
    await act(async () => {
      finish('ok');
      await Promise.resolve();
    });
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(question()).toBeNull();
  });

  it('asks nothing after a create, whatever was typed while it ran, and asks after a create that stays', async () => {
    let finish: (value: string) => void = () => {};
    save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const typeWhileItRuns = async (): Promise<void> => {
      type('second');
      fireEvent.click(screen.getByText('save'));
      await waitFor(() => {
        expect(save).toHaveBeenCalled();
      });
      type('third');
      await act(async () => {
        finish('ok');
        await Promise.resolve();
      });
    };
    open('create');
    await typeWhileItRuns();
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(question()).toBeNull();

    cleanup();
    save.mockClear();
    open('create-another');
    await typeWhileItRuns();
    fireEvent.click(screen.getByText('to the list'));
    expect(await screen.findByText('common.unsavedChangesTitle')).toBeTruthy();
  });

  it('takes the saved values as the new start, and asks again after a refused save', async () => {
    save.mockResolvedValueOnce('ok').mockRejectedValueOnce(new Error('refused'));
    open();
    type('second');
    fireEvent.click(screen.getByText('save'));
    await screen.findByText('saved');
    fireEvent.click(screen.getByText('other tab'));
    expect(question()).toBeNull();

    type('third');
    fireEvent.click(screen.getByText('save'));
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(2);
    });
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText('to the list'));
    expect(await screen.findByText('common.unsavedChangesTitle')).toBeTruthy();
  });
});

describe('leavingOf', () => {
  it('tells a page from an inner panel and a filter', () => {
    const at = (search: string, pathname = '/settings') => ({ pathname, search });
    expect(leavingOf(at(''), at('', '/users'))).toBe('page');
    expect(leavingOf(at('?tab=ai&sub=a'), at('?tab=ai&sub=b'))).toBe('panel');
    expect(leavingOf(at('?tab=ai&sub=a'), at('?tab=email'))).toBe('page');
    expect(leavingOf(at('?page=1'), at('?page=2'))).toBeNull();
  });
});

describe('the router of the app', () => {
  it('writes the URL at once, so two changes in one handler both stay (useTab)', () => {
    function Two(): React.JSX.Element {
      const [, setParams] = useSearchParams();
      const set = (name: string): void => {
        setParams(
          () => {
            const next = new URLSearchParams(window.location.search);
            next.set(name, '1');
            return next;
          },
          { replace: true },
        );
      };
      return (
        <button
          onClick={() => {
            set('a');
            set('b');
          }}
        >
          both
        </button>
      );
    }
    window.history.replaceState(null, '', '/two');
    render(<RouterProvider router={createBrowserRouter([{ path: '*', element: <Two /> }])} />);
    fireEvent.click(screen.getByText('both'));
    expect(window.location.search).toBe('?a=1&b=1');
  });
});
