// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { state, patchMock, getMock } = vi.hoisted(() => ({
  patchMock: vi.fn((): Promise<unknown> => Promise.resolve({})),
  getMock: vi.fn((path: string) =>
    Promise.resolve(
      path === '/v1/portal/branding'
        ? { country: 'DE' }
        : { enabled: false, method: null, methods: [] },
    ),
  ),
  state: {
    driver: {
      id: 'drv_1',
      firstName: 'Ada',
      lastName: 'Driver',
      email: 'ada@example.com',
      phone: '+49301234567',
      language: 'en',
      timezone: 'UTC',
      themePreference: 'light',
      uiTheme: 'default',
      distanceUnit: 'miles',
      priceDisplay: null,
      isActive: true,
      emailVerified: true,
    },
    theme: 'light',
    uiTheme: 'default',
    hydrate: vi.fn(),
    refreshDriver: vi.fn(() => Promise.resolve()),
    applyLanguageLocal: vi.fn(() => Promise.resolve()),
    applyTimezoneLocal: vi.fn(),
    applyThemeLocal: vi.fn(),
    applyUiThemeLocal: vi.fn(),
    applyDistanceUnitLocal: vi.fn(),
  },
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: typeof state) => unknown) => selector(state),
}));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super('api');
    }
  }
  return {
    api: { patch: patchMock, get: getMock },
    ApiError,
    getApiErrorCode: (err: unknown) =>
      err instanceof ApiError ? ((err.body as { code?: string }).code ?? null) : null,
    getApiErrorFieldDetails: (err: unknown) =>
      err instanceof ApiError
        ? ((err.body as { details?: Record<string, string> }).details ?? {})
        : {},
  };
});
vi.mock('@/lib/avatar', () => ({ useDriverAvatar: () => ({ data: null }) }));
vi.mock('../AvatarEditor', () => ({ AvatarField: () => null }));
vi.mock('@/hooks/use-price-display', () => ({ useCompanyPriceDisplay: () => 'gross' }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { ApiError } from '@/lib/api';
import { AccountPersonalInfo } from '../AccountPersonalInfo';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.driver.phone = '+49301234567';
});

function mount(): HTMLInputElement {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountPersonalInfo />
    </QueryClientProvider>,
  );
  return screen.getByLabelText<HTMLInputElement>('profile.phone');
}

function save(field: HTMLInputElement): void {
  fireEvent.submit(field.closest('form') as HTMLFormElement);
}

describe('AccountPersonalInfo phone number', () => {
  it('shows the stored number with its country code in the company grouping', async () => {
    const field = mount();
    await waitFor(() => {
      expect(field.value).toBe('+49 30 1234567');
    });
  });

  it('gives a national number the company country code and saves it in E.164', async () => {
    Object.assign(state.driver, { phone: null });
    const field = mount();
    // The company country comes with the public branding.
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/portal/branding');
    });
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.change(field, { target: { value: '0151 23456789' } });
    fireEvent.blur(field);
    expect(field.value).toBe('+49 1512 3456789');
    save(field);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/portal/driver/profile',
        expect.objectContaining({ phone: '+4915123456789' }),
      );
    });
  });

  it('names an invalid number at the field and saves nothing', async () => {
    const field = mount();
    fireEvent.change(field, { target: { value: '12' } });
    save(field);
    expect(await screen.findByText('validation.phone')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('shows a number the server refused at the field', async () => {
    patchMock.mockRejectedValueOnce(
      new ApiError(400, { code: 'VALIDATION_ERROR', details: { phone: 'Enter a valid phone' } }),
    );
    const field = mount();
    save(field);
    expect(await screen.findByText('validation.phone')).toBeTruthy();
    expect(screen.queryByText('profile.profileUpdateFailed')).toBeNull();
  });

  it('announces a refused profile save as a form error', async () => {
    patchMock.mockRejectedValueOnce(new Error('down'));
    const field = mount();
    save(field);
    const error = await screen.findByText('profile.profileUpdateFailed');
    expect(error.getAttribute('role')).toBe('alert');
  });

  it('names a name of only spaces at its field and saves nothing', () => {
    const field = mount();
    const last = screen.getByLabelText<HTMLInputElement>('profile.lastName');
    fireEvent.change(last, { target: { value: '   ' } });
    save(field);
    expect(screen.getByText('validation.required')).toBeTruthy();
    expect(last.getAttribute('aria-invalid')).toBe('true');
    expect(patchMock).not.toHaveBeenCalled();
  });
});
