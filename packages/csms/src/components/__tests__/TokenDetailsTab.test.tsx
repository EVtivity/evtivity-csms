// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { patchMock, ApiError } = vi.hoisted(() => ({
  patchMock: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      public body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', () => ({ api: { patch: patchMock, delete: vi.fn() }, ApiError }));
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'USD', isError: false, refetch: vi.fn() }),
}));
vi.mock('@/components/driver-combobox', () => ({ DriverCombobox: () => null }));
vi.mock('@/components/token/TokenFleetSelect', () => ({ TokenFleetSelect: () => null }));
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));
const access = vi.hoisted(() => ({ fleetCardsWrite: true, tokensWrite: true, allSites: true }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) =>
      permission === 'fleetCards:write'
        ? access.fleetCardsWrite
        : permission === 'tokens:write'
          ? access.tokensWrite
          : true,
    useHasAllSiteAccess: () => access.allSites,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { TokenDetailsTab } from '../token/TokenDetailsTab';

const TOKEN = {
  id: 'dtk_1',
  driverId: null,
  idToken: 'CARD-1',
  tokenType: 'ISO14443',
  isActive: true,
  prepaidBalanceCents: null as number | null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  driverFirstName: null,
  driverLastName: null,
  driverEmail: null,
};

function submitForm(label: string): void {
  const form = screen.getByLabelText(label).closest('form');
  if (form == null) throw new Error('form not found');
  fireEvent.submit(form);
}

function renderTab(
  prepaidBalanceCents: number | null,
  over: Partial<Record<string, unknown>> = {},
): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TokenDetailsTab token={{ ...TOKEN, prepaidBalanceCents, ...over }} timezone="UTC" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  patchMock.mockReset();
  access.fleetCardsWrite = true;
  access.tokensWrite = true;
  access.allSites = true;
});

describe('TokenDetailsTab fleet card access', () => {
  it('offers no edit or delete of a fleet card without fleetCards:write', () => {
    access.fleetCardsWrite = false;
    renderTab(null, { fleetId: 'flt_1' });
    expect(screen.queryByText('common.edit')).toBeNull();
    expect(screen.queryByText('common.delete')).toBeNull();
  });

  it('offers no edit of a fleet card to a site-restricted operator', () => {
    access.allSites = false;
    renderTab(null, { fleetId: 'flt_1' });
    expect(screen.queryByText('common.edit')).toBeNull();
  });

  it('offers no edit or delete of any card without tokens:write', () => {
    access.tokensWrite = false;
    renderTab(null);
    expect(screen.queryByText('common.edit')).toBeNull();
    expect(screen.queryByText('common.delete')).toBeNull();
  });

  it('keeps edit and delete of a card without a fleet', () => {
    access.fleetCardsWrite = false;
    renderTab(null);
    expect(screen.getByText('common.edit')).toBeTruthy();
    expect(screen.getByText('common.delete')).toBeTruthy();
  });
});

describe('TokenDetailsTab prepaid balance', () => {
  it('shows the prepaid balance in the company currency', () => {
    renderTab(2500);
    expect(screen.getByText('$25.00')).toBeTruthy();
  });

  it('shows a postpaid token as not prepaid', () => {
    renderTab(null);
    expect(screen.getByText('tokens.notPrepaid')).toBeTruthy();
  });

  it('saves a prepaid balance in cents', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.click(screen.getByLabelText('tokens.prepaid'));
    fireEvent.change(screen.getByLabelText('tokens.prepaidBalance (USD)'), {
      target: { value: '12.34' },
    });
    submitForm('tokens.prepaidBalance (USD)');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ prepaidBalanceCents: 1234, expectedPrepaidBalanceCents: null }),
      );
    });
  });

  // A save that does not change the balance never writes it back, so a
  // debit between loading the form and saving is kept.
  it('sends no balance when only the expiry changes', async () => {
    patchMock.mockResolvedValue({});
    renderTab(5000);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.expiresAt'), {
      target: { value: '2031-01-01' },
    });
    submitForm('tokens.expiresAt');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalled();
    });
    const body = patchMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('prepaidBalanceCents');
    expect(body).not.toHaveProperty('expectedPrepaidBalanceCents');
  });

  it('saves and blocks an RFID card whose balance is below zero', async () => {
    patchMock.mockResolvedValue({});
    renderTab(-250);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.click(screen.getByLabelText('common.active'));
    submitForm('tokens.prepaidBalance (USD)');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalled();
    });
    const body = patchMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toMatchObject({ isActive: false });
    // The balance is kept: it is not part of the change.
    expect(body).not.toHaveProperty('prepaidBalanceCents');
  });

  it('still refuses a negative balance that was typed', () => {
    renderTab(-250);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.prepaidBalance (USD)'), {
      target: { value: '-3' },
    });
    submitForm('tokens.prepaidBalance (USD)');

    expect(patchMock).not.toHaveBeenCalled();
  });

  it('refuses a balance above the largest one at the field', () => {
    renderTab(500);
    fireEvent.click(screen.getByText('common.edit'));
    const field = screen.getByLabelText('tokens.prepaidBalance (USD)');
    fireEvent.change(field, { target: { value: '1000000.01' } });
    submitForm('tokens.prepaidBalance (USD)');
    expect(screen.getByText('validation.max')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('sends a changed balance with the balance it was loaded with', async () => {
    patchMock.mockResolvedValue({});
    renderTab(5000);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.prepaidBalance (USD)'), {
      target: { value: '60' },
    });
    submitForm('tokens.prepaidBalance (USD)');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ prepaidBalanceCents: 6000, expectedPrepaidBalanceCents: 5000 }),
      );
    });
  });

  it('requires a balance for a prepaid token', () => {
    renderTab(null);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.click(screen.getByLabelText('tokens.prepaid'));
    submitForm('tokens.prepaidBalance (USD)');

    expect(screen.getByText('validation.required')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('makes a prepaid token postpaid again', async () => {
    patchMock.mockResolvedValue({});
    renderTab(500);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.click(screen.getByLabelText('tokens.prepaid'));
    submitForm('tokens.prepaid');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ prepaidBalanceCents: null, expectedPrepaidBalanceCents: 500 }),
      );
    });
  });
});

describe('TokenDetailsTab expiry and deactivation', () => {
  it('shows an active token past its expiry as Expired, with its expiry', () => {
    renderTab(null, { expiresAt: '2020-01-01T00:00:00Z' });
    expect(screen.getByText('tokens.expiredBadge')).toBeTruthy();
    expect(screen.getByText('2020-01-01T00:00:00Z')).toBeTruthy();
  });

  it('shows Never for a token without expiry', () => {
    renderTab(null, { expiresAt: null });
    expect(screen.getByText('tokens.noExpiry')).toBeTruthy();
  });

  it('shows who deactivated an inactive token and why', () => {
    renderTab(null, {
      isActive: false,
      revokedAt: '2026-02-01T00:00:00Z',
      revokedReason: 'Lost card',
      deactivatedBy: 'driver',
    });
    expect(screen.getByText('tokens.revokedBadge')).toBeTruthy();
    expect(screen.getByText('tokens.deactivatedByValue.driver')).toBeTruthy();
    expect(screen.getByText('Lost card')).toBeTruthy();
  });

  it('marks an inactive token as lost, without turning it on', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, { isActive: false, revokedReason: 'Driver deactivated' });
    fireEvent.click(screen.getByText('common.edit'));
    const reason = screen.getByLabelText<HTMLInputElement>('tokens.deactivationReason');
    expect(reason.value).toBe('Driver deactivated');
    fireEvent.change(reason, { target: { value: 'Lost' } });
    fireEvent.submit(reason.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(expect.stringContaining('/v1/tokens/'), {
        revokedReason: 'Lost',
      });
    });
  });

  // Expires is the shared date field and hour and minute
  // selects, never the browser's datetime-local picker.
  it('edits the expiry with the shared date and time controls', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, { expiresAt: null });

    fireEvent.click(screen.getByText('common.edit'));
    const date = screen.getByLabelText('tokens.expiresAt');
    expect(date.getAttribute('type')).toBe('text');
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
    fireEvent.change(date, { target: { value: '2031-03-04' } });
    fireEvent.change(screen.getByLabelText('tokens.expiresAt common.hour'), {
      target: { value: '17' },
    });
    fireEvent.change(screen.getByLabelText('tokens.expiresAt common.minute'), {
      target: { value: '45' },
    });
    submitForm('tokens.expiresAt');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ expiresAt: '2031-03-04T17:45:00.000Z' }),
      );
    });
  });

  it('saves a cleared expiry as null', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, { expiresAt: '2030-01-01T00:00:00Z' });

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.expiresAt'), { target: { value: '' } });
    submitForm('tokens.expiresAt');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ expiresAt: null }),
      );
    });
  });

  it('shows the API error when the save fails', async () => {
    patchMock.mockRejectedValue(
      new ApiError(409, { error: 'Token already registered', code: 'TOKEN_DUPLICATE' }),
    );
    renderTab(null);

    fireEvent.click(screen.getByText('common.edit'));
    submitForm('tokens.expiresAt');

    // The test t() echoes keys, so the helper falls back to the API message.
    expect(await screen.findByText('Token already registered')).toBeTruthy();
  });
});

describe('TokenDetailsTab token value', () => {
  it('shows the value as a copyable id under Token, and the type under Type', () => {
    renderTab(null);
    expect(screen.getByText('tokens.token')).toBeDefined();
    expect(screen.getByText('tokens.type')).toBeDefined();
    const value = screen.getByTitle('CARD-1');
    expect(value.closest('button')).not.toBeNull();
    expect(screen.getByText('ISO14443')).toBeDefined();
  });

  it('labels the edit fields Token and Type', () => {
    renderTab(null);
    fireEvent.click(screen.getByText('common.edit'));
    expect(screen.getByLabelText('tokens.token')).toHaveProperty('value', 'CARD-1');
    expect(screen.getByLabelText('tokens.type')).toHaveProperty('value', 'ISO14443');
  });
});

describe('TokenDetailsTab label', () => {
  it('leaves the label to the page header and edits it in the form', () => {
    renderTab(null, { label: 'Pool RFID card, fleet 3' });
    expect(screen.queryByText('Pool RFID card, fleet 3')).toBeNull();
    expect(screen.queryByText('tokens.label')).toBeNull();

    fireEvent.click(screen.getByText('common.edit'));
    expect(screen.getByLabelText('tokens.label')).toHaveProperty(
      'value',
      'Pool RFID card, fleet 3',
    );
  });

  it('saves a trimmed label', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null);

    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.label'), {
      target: { value: '  Spare card  ' },
    });
    submitForm('tokens.label');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ label: 'Spare card' }),
      );
    });
  });

  it('clears an emptied label', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, { label: 'Spare card' });

    fireEvent.click(screen.getByText('common.edit'));
    expect(screen.getByLabelText('tokens.label')).toHaveProperty('value', 'Spare card');
    fireEvent.change(screen.getByLabelText('tokens.label'), { target: { value: ' ' } });
    submitForm('tokens.label');

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ label: null }),
      );
    });
  });
});

describe('TokenDetailsTab sessions at once', () => {
  it('shows the company setting for a card without a value', () => {
    renderTab(null, { concurrentSessionLimit: null, companySessionsAtOnce: 3 });
    expect(screen.getByTestId('token-sessions-at-once').textContent).toBe(
      'tokens.sessionsAtOnceCompany',
    );
  });

  it('shows the card value, and 1 for a prepaid card', () => {
    renderTab(null, { concurrentSessionLimit: 4, companySessionsAtOnce: 1 });
    expect(screen.getByTestId('token-sessions-at-once').textContent).toBe('4');
    cleanup();
    renderTab(500, { concurrentSessionLimit: 4, companySessionsAtOnce: 1 });
    expect(screen.getByTestId('token-sessions-at-once').textContent).toBe(
      'tokens.sessionsAtOncePrepaid',
    );
  });

  it('saves a card value, and null when it is emptied', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, { concurrentSessionLimit: null, companySessionsAtOnce: 1 });
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.sessionsAtOnce'), { target: { value: '3' } });
    submitForm('tokens.sessionsAtOnce');
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ concurrentSessionLimit: 3 }),
      );
    });
    cleanup();
    patchMock.mockReset();
    patchMock.mockResolvedValue({});
    renderTab(null, { concurrentSessionLimit: 3, companySessionsAtOnce: 1 });
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.sessionsAtOnce'), { target: { value: '' } });
    submitForm('tokens.sessionsAtOnce');
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/tokens/dtk_1',
        expect.objectContaining({ concurrentSessionLimit: null }),
      );
    });
  });

  it('sends no value when it did not change', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, { concurrentSessionLimit: 2, companySessionsAtOnce: 1 });
    fireEvent.click(screen.getByText('common.edit'));
    submitForm('tokens.sessionsAtOnce');
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalled();
    });
    const body = patchMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('concurrentSessionLimit');
  });

  it.each([['0'], ['101'], ['1.5']])('refuses %j without saving', (value) => {
    renderTab(null, { concurrentSessionLimit: null, companySessionsAtOnce: 1 });
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.sessionsAtOnce'), { target: { value } });
    submitForm('tokens.sessionsAtOnce');
    expect(screen.getByText('tokens.sessionsAtOnceInvalid')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
  });
});

// Without drivers:read the API sends the driver id with null names (discussion 80 D12).
describe('TokenDetailsTab driver without drivers:read', () => {
  const HIDDEN = { driverId: 'drv_hidden', driverFirstName: null, driverLastName: null };

  it('shows an unnamed driver, not unassigned', () => {
    renderTab(null, HIDDEN);
    expect(screen.getByTestId('token-driver-unnamed').textContent).toBe('common.unnamedDriver');
    expect(screen.queryByText('tokens.unassigned')).toBeNull();
    expect(document.body.textContent).not.toContain('drv_hidden');
  });

  it('keeps the driver on save', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, HIDDEN);
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.click(screen.getByLabelText('tokens.prepaid'));
    fireEvent.change(screen.getByLabelText('tokens.prepaidBalance (USD)'), {
      target: { value: '1.00' },
    });
    submitForm('tokens.prepaidBalance (USD)');
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledTimes(1);
    });
    expect(patchMock.mock.calls[0]?.[1]).not.toHaveProperty('driverId');
  });
});

describe('TokenDetailsTab with a stored vehicle id of a wrong form', () => {
  it('saves the other fields, and checks a new value', async () => {
    patchMock.mockResolvedValue({});
    renderTab(null, { idToken: 'T-VIN', tokenType: 'VIN' });
    fireEvent.click(screen.getByText('common.edit'));
    fireEvent.change(screen.getByLabelText('tokens.token'), { target: { value: 'T-VIN-2' } });
    submitForm('tokens.token');
    expect(screen.getByText('vehicles.vinFormat')).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('tokens.token'), { target: { value: 'T-VIN' } });
    fireEvent.change(screen.getByLabelText('tokens.label'), { target: { value: 'Van' } });
    submitForm('tokens.token');
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/tokens/dtk_1', { label: 'Van' });
    });
  });
});
