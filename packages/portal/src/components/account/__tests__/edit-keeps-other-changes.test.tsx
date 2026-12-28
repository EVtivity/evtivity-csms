// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The driver has the portal and the app open, and an operator edits the same
// driver. An open form keeps what was typed, shows the rest as it is stored now,
// and a save sends the edited fields only.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { get, patch } = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get, patch, post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/lib/avatar', () => ({ useDriverAvatar: () => ({ data: null }) }));
vi.mock('../AvatarEditor', () => ({ AvatarField: () => null }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { useAuth, type Driver } from '@/lib/auth';
import { usePhoneInput } from '@/hooks/use-phone-input';
import { AccountBillingAddress } from '../AccountBillingAddress';
import { AccountPersonalInfo } from '../AccountPersonalInfo';

const ADDRESS = {
  billingName: 'Ada Driver',
  billingStreet: 'Main St 1',
  billingCity: 'Berlin',
  billingState: null,
  billingZip: '10115',
  billingCountry: 'Germany',
};

/** The driver as the server has them now. */
let stored: Driver & { billingAddress: typeof ADDRESS };
let queryClient: QueryClient;

beforeEach(() => {
  stored = {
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
    billingAddress: ADDRESS,
  };
  useAuth.setState({ driver: { ...stored }, isAuthenticated: true });
  get.mockImplementation((path: string) =>
    Promise.resolve(
      path === '/v1/portal/auth/me'
        ? structuredClone(stored)
        : path === '/v1/portal/branding'
          ? { country: 'DE' }
          : {},
    ),
  );
  patch.mockResolvedValue({});
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const input = (label: string): HTMLInputElement => screen.getByLabelText<HTMLInputElement>(label);

function type(label: string, value: string): void {
  fireEvent.change(input(label), { target: { value } });
}

function mount(form: React.JSX.Element): void {
  render(<QueryClientProvider client={queryClient}>{form}</QueryClientProvider>);
}

/** Another device or an operator changed the driver, and the driver comes back to the page. */
async function changedElsewhere(change: Partial<typeof stored>): Promise<void> {
  Object.assign(stored, change);
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await Promise.resolve();
  });
}

describe('Personal Info', () => {
  it('reads the profile when it opens', async () => {
    Object.assign(stored, { lastName: 'Changed In The App' });
    mount(<AccountPersonalInfo />);
    expect(input('profile.lastName').value).toBe('Driver');
    await waitFor(() => {
      expect(input('profile.lastName').value).toBe('Changed In The App');
    });
  });

  it('keeps the typed name, follows the rest and saves the name only', async () => {
    mount(<AccountPersonalInfo />);
    type('profile.firstName', 'Ada Maria');
    await changedElsewhere({
      firstName: 'Augusta',
      distanceUnit: 'km',
      timezone: 'Europe/Berlin',
      phone: '+49307654321',
    });
    await waitFor(() => {
      expect(input('profile.distanceUnit').value).toBe('km');
    });
    expect(input('profile.phone').value).toBe('+49 30 7654321');
    expect(input('profile.firstName').value).toBe('Ada Maria');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith('/v1/portal/driver/profile', { firstName: 'Ada Maria' });
    });
  });

  it('follows the profile again after its own save', async () => {
    mount(<AccountPersonalInfo />);
    type('profile.firstName', 'Ada Maria');
    patch.mockImplementation(() => {
      Object.assign(stored, { firstName: 'Ada Maria' });
      return Promise.resolve({});
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await screen.findByText('profile.profileUpdated');
    await changedElsewhere({ firstName: 'Augusta' });
    await waitFor(() => {
      expect(input('profile.firstName').value).toBe('Augusta');
    });
  });

  it('starts fresh for another driver', async () => {
    mount(<AccountPersonalInfo />);
    type('profile.firstName', 'Ada Maria');
    await changedElsewhere({ id: 'drv_2', firstName: 'Grace' });
    await waitFor(() => {
      expect(input('profile.firstName').value).toBe('Grace');
    });
  });
});

describe('the phone field', () => {
  const wrapper = ({ children }: { children: React.ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const setup = async () => {
    const hook = renderHook(({ stored: number }) => usePhoneInput(number), {
      wrapper,
      initialProps: { stored: '+49301234567' },
    });
    await waitFor(() => {
      expect(hook.result.current.value).toBe('+49 30 1234567');
    });
    return hook;
  };

  it('follows the stored number after a visit without an edit', async () => {
    const { result, rerender } = await setup();
    act(() => {
      result.current.onBlur();
    });
    expect(result.current.edited).toBe(false);
    rerender({ stored: '+49307654321' });
    expect(result.current.value).toBe('+49 30 7654321');
  });

  it('keeps a typed number until it is the stored one', async () => {
    const { result, rerender } = await setup();
    act(() => {
      result.current.onChange('+49 30 1111111');
    });
    expect(result.current.edited).toBe(true);
    rerender({ stored: '+49307654321' });
    expect(result.current.value).toBe('+49 30 1111111');
    rerender({ stored: '+49301111111' });
    expect(result.current.edited).toBe(false);
    rerender({ stored: '+49302222222' });
    expect(result.current.value).toBe('+49 30 2222222');
  });
});

describe('Billing Address', () => {
  it('keeps the typed street, follows the city and saves the street only', async () => {
    mount(<AccountBillingAddress />);
    await waitFor(() => {
      expect(input('billingAddress.street').value).toBe('Main St 1');
    });
    type('billingAddress.street', 'Park Ave 2');
    Object.assign(stored, { billingAddress: { ...ADDRESS, billingCity: 'Hamburg' } });
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => {
      expect(input('billingAddress.city').value).toBe('Hamburg');
    });
    expect(input('billingAddress.street').value).toBe('Park Ave 2');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(patch).toHaveBeenCalledWith('/v1/portal/driver/billing-address', {
        billingStreet: 'Park Ave 2',
      });
    });
  });
});
