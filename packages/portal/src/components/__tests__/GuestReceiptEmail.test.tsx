// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn(() => Promise.resolve({})) }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<object>()),
  api: { get: vi.fn(), post: postMock },
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { GuestReceiptEmail } from '../GuestSessionPayment';

afterEach(cleanup);

it('names a wrong format at the field and sends nothing', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <GuestReceiptEmail sessionToken="tok" startKey="key" address="a***@example.com" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'guestSession.changeEmail' }));
  const field = screen.getByLabelText('guest.emailForReceipt');
  fireEvent.change(field, { target: { value: 'walt@gmail' } });
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
  expect(screen.getByText('guest.emailInvalid')).toBeTruthy();
  expect(postMock).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: 'walt@gmail.com' } });
  expect(screen.queryByText('guest.emailInvalid')).toBeNull();
});
