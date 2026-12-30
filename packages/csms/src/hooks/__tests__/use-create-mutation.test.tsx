// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// @vitest-environment jsdom

import { Suspense, lazy } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { useCreateMutation } from '../use-create-mutation';

afterEach(cleanup);

/** A form resets its mutation when a field changes. */
let resetCreate = (): void => {};

function setup(create: () => Promise<{ id: string }>, stays = false) {
  // The page of the new record loads slowly.
  let loaded: (page: { default: () => React.JSX.Element }) => void = () => {};
  const Detail = lazy(
    () =>
      new Promise<{ default: () => React.JSX.Element }>((resolve) => {
        loaded = resolve;
      }),
  );
  function Form(): React.JSX.Element {
    const navigate = useNavigate();
    const mutation = useCreateMutation({
      mutationFn: create,
      onSuccess: ({ id }) => {
        if (stays) return false;
        void navigate(`/things/${id}`);
        return true;
      },
    });
    resetCreate = mutation.reset;
    return (
      <button
        disabled={mutation.isPending}
        onClick={() => {
          mutation.mutate();
        }}
      >
        {mutation.isSuccess ? 'created' : 'create'}
      </button>
    );
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/things/new']}>
        <Suspense fallback={<p>loading</p>}>
          <Routes>
            <Route path="/things/new" element={<Form />} />
            <Route path="/things/:id" element={<Detail />} />
          </Routes>
        </Suspense>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    finishLoading: () => {
      loaded({ default: () => <p>detail</p> });
    },
  };
}

const button = () => screen.getByRole<HTMLButtonElement>('button');

describe('useCreateMutation', () => {
  it('keeps the button off until the page of the new record is there', async () => {
    const create = vi.fn(() => Promise.resolve({ id: '1' }));
    const { finishLoading } = setup(create);
    fireEvent.click(button());
    // The answer is there, the old page still shows: a second press sends nothing.
    await screen.findByText('created');
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
    expect(create).toHaveBeenCalledTimes(1);
    finishLoading();
    expect(await screen.findByText('detail')).toBeTruthy();
  });

  it('sends a second press that comes before the button is off only once', async () => {
    const create = vi.fn(() => Promise.resolve({ id: '1' }));
    const { finishLoading } = setup(create);
    act(() => {
      button().click();
      button().click();
    });
    await screen.findByText('created');
    expect(create).toHaveBeenCalledTimes(1);
    finishLoading();
    expect(await screen.findByText('detail')).toBeTruthy();
  });

  it('keeps the button off when a field is changed while it runs and while the page loads', async () => {
    let answer: (thing: { id: string }) => void = () => {};
    const create = vi.fn(
      () =>
        new Promise<{ id: string }>((resolve) => {
          answer = resolve;
        }),
    );
    const { finishLoading } = setup(create);
    fireEvent.click(button());
    await waitFor(() => {
      expect(create).toHaveBeenCalledTimes(1);
    });
    act(() => {
      resetCreate();
    });
    expect(button().disabled).toBe(true);
    await act(async () => {
      answer({ id: '1' });
      await Promise.resolve();
    });
    act(() => {
      resetCreate();
    });
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
    expect(create).toHaveBeenCalledTimes(1);
    finishLoading();
    expect(await screen.findByText('detail')).toBeTruthy();
  });

  it('offers the button again after an error', async () => {
    const create = vi.fn(() => Promise.reject(new Error('no')));
    setup(create);
    fireEvent.click(button());
    await waitFor(() => {
      expect(create).toHaveBeenCalledTimes(1);
      expect(button().disabled).toBe(false);
    });
    fireEvent.click(button());
    await waitFor(() => {
      expect(create).toHaveBeenCalledTimes(2);
    });
  });

  it('offers the button again when the page stays for the next record', async () => {
    setup(() => Promise.resolve({ id: '1' }), true);
    fireEvent.click(button());
    await screen.findByText('created');
    expect(button().disabled).toBe(false);
  });
});
