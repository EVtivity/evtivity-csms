// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { QueryClientProvider, useMutation } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Button } from '@/components/ui/button';
import { queryClient } from '../query';

// Resend Invite pressed twice in the same moment sent two emails. The browser runs all microtasks
// between two clicks, but no timer: the page has to know by then that the first write runs.

const send = vi.fn(() => new Promise<void>(() => undefined));

function Page(): React.JSX.Element {
  const write = useMutation({ mutationFn: send });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        write.mutate();
      }}
    >
      <Button type="submit" disabled={write.isPending}>
        Send
      </Button>
    </form>
  );
}

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeEach(() => {
  render(
    <QueryClientProvider client={queryClient}>
      <Page />
    </QueryClientProvider>,
  );
  // As in a browser: no `act` that would also run the timers.
  env.IS_REACT_ACT_ENVIRONMENT = false;
});

afterEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = true;
  cleanup();
  queryClient.clear();
});

it('a second press in the same moment finds the button off', async () => {
  const button = screen.getByRole<HTMLButtonElement>('button');
  button.click();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  expect(button.disabled).toBe(true);
  button.click();
  expect(send).toHaveBeenCalledTimes(1);
});
