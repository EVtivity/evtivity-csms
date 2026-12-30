// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({
  api: { post: postMock },
  getApiErrorFieldDetails: () => ({}),
}));
vi.mock('@/components/driver-combobox', () => ({ DriverCombobox: () => null }));
vi.mock('@/components/token/TokenFleetSelect', () => ({ TokenFleetSelect: () => null }));
vi.mock('@/components/saved-message', () => ({ useCreatedToast: () => vi.fn() }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: (permission: string) => permission === 'tokens:write' };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { TokenCreate } from '../TokenCreate';

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TokenCreate />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function submit(): void {
  const form = screen.getByLabelText('tokens.sessionsAtOnce').closest('form');
  if (form == null) throw new Error('form not found');
  fireEvent.submit(form);
}

afterEach(() => {
  cleanup();
  postMock.mockReset();
});

describe('New Token sessions at once', () => {
  it('sends the value typed', async () => {
    postMock.mockResolvedValue({ id: 'dtk_1' });
    renderPage();
    fireEvent.change(screen.getByLabelText('tokens.token'), { target: { value: 'CARD-1' } });
    fireEvent.change(screen.getByLabelText('tokens.sessionsAtOnce'), { target: { value: '2' } });
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/tokens',
        expect.objectContaining({ idToken: 'CARD-1', concurrentSessionLimit: 2 }),
      );
    });
  });

  it('sends no value when the field is empty', async () => {
    postMock.mockResolvedValue({ id: 'dtk_1' });
    renderPage();
    fireEvent.change(screen.getByLabelText('tokens.token'), { target: { value: 'CARD-1' } });
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalled();
    });
    expect(postMock.mock.calls[0]?.[1]).not.toHaveProperty('concurrentSessionLimit');
  });

  it('refuses a value out of range without sending it', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('tokens.token'), { target: { value: 'CARD-1' } });
    fireEvent.change(screen.getByLabelText('tokens.sessionsAtOnce'), { target: { value: '101' } });
    submit();
    expect(screen.getByText('tokens.sessionsAtOnceInvalid')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });
});

describe('New Token of a vehicle id type', () => {
  it.each([
    ['MacAddress', '00:1A:2B:3C:4D:5G', 'tokens.macAddressFormat'],
    ['EVCCID', '00:1A:2B:3C:4D:5G', 'vehicles.evccidFormat'],
    ['VIN', 'WVWZZZ1JZXW00000', 'vehicles.vinFormat'],
  ])('says what a %s looks like and sends nothing', (tokenType, value, message) => {
    renderPage();
    fireEvent.change(screen.getByLabelText('tokens.type'), { target: { value: tokenType } });
    fireEvent.change(screen.getByLabelText('tokens.token'), { target: { value } });
    submit();
    expect(screen.getByText(message)).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });
});
