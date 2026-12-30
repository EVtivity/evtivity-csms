// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock, patchMock, canWrite, syncs } = vi.hoisted(() => ({
  syncs: { rows: [] as object[] },
  getMock: vi.fn(),
  postMock: vi.fn(),
  patchMock: vi.fn(),
  canWrite: { value: true },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { reason?: string }) =>
      values?.reason == null ? key : `${key} ${values.reason}`,
  }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock, patch: patchMock, delete: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => canWrite.value,
    useAuth: (selector: (s: Record<string, unknown>) => unknown) => selector({ user: null }),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-paginated-query', () => ({
  usePaginatedQuery: () => ({ data: syncs.rows, page: 1, totalPages: 1, setPage: vi.fn() }),
}));
vi.mock('@/components/EntityHistoryTab', () => ({ EntityHistoryTab: () => null }));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));

import { ApiError } from '@/lib/api';
import { RoamingPartnerCreate } from '../RoamingPartnerCreate';
import { RoamingPartnerDetail } from '../RoamingPartnerDetail';

function renderAt(path: string, element: React.JSX.Element, route: string): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const PARTNER = {
  id: 'opr_000000000001',
  name: 'Peer',
  countryCode: 'NL',
  partyId: 'SIM',
  status: 'pending',
  version: '2.2.1',
  versionUrl: 'http://ocpi-simulator:7105/ocpi/versions',
  allowPrivateNetwork: false,
  roles: [],
  ourRoles: [],
  approvedRoles: [],
  rolesApprovedAt: null,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
  endpoints: [],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  canWrite.value = true;
  syncs.rows = [];
});

describe('Roaming partner create checks', () => {
  function fill(country: string, url: string): void {
    fireEvent.change(screen.getByLabelText('common.name'), { target: { value: ' Peer ' } });
    fireEvent.change(screen.getByLabelText('roaming.partners.countryCode'), {
      target: { value: country },
    });
    fireEvent.change(screen.getByLabelText('roaming.partners.partyIdLabel'), {
      target: { value: 'SIM' },
    });
    fireEvent.change(screen.getByLabelText('roaming.partners.versionsUrl'), {
      target: { value: url },
    });
    fireEvent.click(screen.getByText('common.create'));
  }

  it.each([
    ['N1', '', 'roaming.partners.countryCodeLength'],
    ['NL', 'peer.example', 'validation.invalidUrl'],
  ])('refuses country %j with versions URL %j', async (country, url, message) => {
    renderAt('/new', <RoamingPartnerCreate />, '/new');
    fill(country, url);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('trims the name and the versions URL', async () => {
    postMock.mockResolvedValue({ partner: { id: 'opr_1' }, registrationToken: 'tok' });
    renderAt('/new', <RoamingPartnerCreate />, '/new');
    fill('NL', ' https://peer.example/versions ');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/ocpi/partners',
        expect.objectContaining({ name: 'Peer', versionUrl: 'https://peer.example/versions' }),
      );
    });
  });
});

describe('Roaming partner private network flag', () => {
  it('create sends allowPrivateNetwork, off unless checked', async () => {
    postMock.mockResolvedValue({ partner: { id: 'opr_1' }, registrationToken: 'tok' });
    renderAt('/new', <RoamingPartnerCreate />, '/new');

    fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'Peer' } });
    fireEvent.change(screen.getByLabelText('roaming.partners.countryCode'), {
      target: { value: 'NL' },
    });
    fireEvent.change(screen.getByLabelText('roaming.partners.partyIdLabel'), {
      target: { value: 'SIM' },
    });
    fireEvent.click(screen.getByLabelText('roaming.partners.allowPrivateNetwork'));
    fireEvent.click(screen.getByText('common.create'));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/ocpi/partners',
        expect.objectContaining({ allowPrivateNetwork: true }),
      );
    });
  });

  it('detail toggles the flag through PATCH', async () => {
    getMock.mockResolvedValue(PARTNER);
    patchMock.mockResolvedValue({ ...PARTNER, allowPrivateNetwork: true });
    renderAt('/partners/opr_000000000001', <RoamingPartnerDetail />, '/partners/:id');

    const checkbox = await screen.findByLabelText('roaming.partners.allowPrivateNetwork');
    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_000000000001', {
        allowPrivateNetwork: true,
      });
    });
  });

  it('detail disables the flag without roaming:write', async () => {
    canWrite.value = false;
    getMock.mockResolvedValue(PARTNER);
    renderAt('/partners/opr_000000000001', <RoamingPartnerDetail />, '/partners/:id');

    const checkbox = await screen.findByLabelText('roaming.partners.allowPrivateNetwork');
    expect((checkbox as HTMLInputElement).disabled).toBe(true);
  });
});

describe('registering with a partner', () => {
  const failed = {
    id: 9,
    module: 'credentials',
    action: 'register',
    status: 'failed',
    errorMessage: 'HTTP 401',
  };

  it('forgets the token when the window closes without a registration', async () => {
    getMock.mockResolvedValue(PARTNER);
    renderAt('/p/opr_1', <RoamingPartnerDetail />, '/p/:id');
    const open = await screen.findByRole('button', { name: 'roaming.partners.register' });
    const field = (): HTMLInputElement =>
      screen.getByLabelText<HTMLInputElement>('roaming.partners.partnerTokenLabel');
    fireEvent.click(open);
    fireEvent.change(field(), { target: { value: 'token-c' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(open);
    expect(field().value).toBe('');
    expect(patchMock).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('asks for the token of the partner, then shows why the registration failed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let registered = false;
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/ocpi/sync-log')
          ? { data: registered ? [failed] : [{ ...failed, id: 3 }] }
          : { ...PARTNER, status: 'disconnected', hasPartnerRegistrationToken: false },
      ),
    );
    patchMock.mockResolvedValue({});
    postMock.mockImplementation(() => {
      registered = true;
      return Promise.resolve({ success: true });
    });
    renderAt('/p/opr_1', <RoamingPartnerDetail />, '/p/:id');
    fireEvent.click(await screen.findByRole('button', { name: 'roaming.partners.register' }));
    expect(postMock).not.toHaveBeenCalled();
    // An empty field says that it is required.
    fireEvent.submit(screen.getByLabelText('roaming.partners.partnerTokenLabel'));
    expect(await screen.findByText('validation.required')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('roaming.partners.partnerTokenLabel'), {
      target: { value: 'token-c' },
    });
    fireEvent.submit(screen.getByLabelText('roaming.partners.partnerTokenLabel'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(
      await screen.findByText('roaming.partners.registerFailed roaming.partners.registerUnknown'),
    ).toBeTruthy();
    expect(patchMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_1', {
      partnerRegistrationToken: 'token-c',
    });
    expect(postMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_1/register', {});
    vi.useRealTimers();
  });
});

describe('the reason of a failed registration', () => {
  async function fail(errorMessage: string): Promise<void> {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let registered = false;
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/ocpi/sync-log')
          ? {
              data: registered
                ? [
                    {
                      id: 9,
                      module: 'credentials',
                      action: 'register',
                      status: 'failed',
                      errorMessage,
                    },
                  ]
                : [],
            }
          : { ...PARTNER, hasPartnerRegistrationToken: true },
      ),
    );
    postMock.mockImplementation(() => {
      registered = true;
      return Promise.resolve({ success: true });
    });
    renderAt('/p/opr_1', <RoamingPartnerDetail />, '/p/:id');
    fireEvent.click(await screen.findByRole('button', { name: 'roaming.partners.register' }));
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
  }
  const enterToken = () =>
    screen.queryByRole('button', { name: 'roaming.partners.enterPartnerToken' });

  it('asks for no other token when the partner was never reached', async () => {
    await fail('PARTNER_NOT_REACHED');
    expect(
      await screen.findByText('roaming.partners.registerFailed roaming.partners.notReached'),
    ).toBeTruthy();
    expect(enterToken()).toBeNull();
  });

  it('opens the window for the token when the stored one was used meanwhile', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/ocpi/sync-log')
          ? { data: [] }
          : { ...PARTNER, hasPartnerRegistrationToken: true },
      ),
    );
    postMock.mockRejectedValue(new ApiError(400, { code: 'PARTNER_REGISTRATION_TOKEN_REQUIRED' }));
    renderAt('/p/opr_1', <RoamingPartnerDetail />, '/p/:id');
    fireEvent.click(await screen.findByRole('button', { name: 'roaming.partners.register' }));
    expect(await screen.findByLabelText('roaming.partners.partnerTokenLabel')).toBeTruthy();
  });

  it('offers another token when the partner refused the stored one', async () => {
    await fail('PARTNER_REFUSED_TOKEN');
    expect(
      await screen.findByText('roaming.partners.registerFailed roaming.partners.refusedToken'),
    ).toBeTruthy();
    expect(enterToken()).not.toBeNull();
  });
});

describe('blocked RFID cards the partner refuses', () => {
  const show = async (refusedTokens: object) => {
    getMock.mockResolvedValue({ ...PARTNER, status: 'connected', refusedTokens });
    renderAt('/p/opr_000000000001', <RoamingPartnerDetail />, '/p/:id');
    await screen.findAllByText('Peer');
    return screen.queryByTestId('refused-tokens')?.textContent ?? null;
  };

  it('are listed with the answer of the partner', async () => {
    const token = {
      idToken: 'CARD-1',
      reason: 'Partner answered 2001',
      refusedAt: '2026-12-01T00:00:00Z',
    };
    const text = await show({ count: 1, tokens: [token] });
    expect(text).toContain('roaming.partners.refusedTokensLine');
    expect(text).toContain('CARD-1');
    expect(text).toContain('Partner answered 2001');
  });

  it('are only counted without the numbers, and not shown when there are none', async () => {
    expect(await show({ count: 3 })).toContain('roaming.partners.refusedTokensLine');
    cleanup();
    expect(await show({ count: 0, tokens: [] })).toBeNull();
  });
});

describe('a connected partner without an approved role', () => {
  const open = (partner: object) => {
    getMock.mockResolvedValue({ ...PARTNER, status: 'connected', ...partner });
    renderAt('/p/opr_000000000001', <RoamingPartnerDetail />, '/p/:id');
  };

  it('says that it gets no data', async () => {
    open({});
    expect(await screen.findByText('roaming.partners.noApprovedRole')).toBeTruthy();
  });

  it('says nothing once a role is approved', async () => {
    open({ approvedRoles: ['EMSP'] });
    await screen.findAllByText('Peer');
    expect(screen.queryByText('roaming.partners.noApprovedRole')).toBeNull();
  });
});

describe('the syncs of a partner', () => {
  it('words the action, and a push left out on purpose is skipped, not failed', async () => {
    getMock.mockResolvedValue({ ...PARTNER, status: 'connected', approvedRoles: ['EMSP'] });
    syncs.rows = [
      {
        id: 1,
        module: 'credentials',
        direction: 'push',
        action: 'push_skipped',
        status: 'failed',
        objectsCount: '0',
        errorMessage: 'PARTNER_WITHOUT_APPROVED_ROLE',
        createdAt: '2026-12-01T00:00:00Z',
      },
    ];
    renderAt('/p/opr_1', <RoamingPartnerDetail />, '/p/:id');
    expect(await screen.findByText('roaming.syncActions.push_skipped')).toBeTruthy();
    expect(screen.getByText('roaming.syncStatuses.skipped')).toBeTruthy();
    expect(screen.queryByText('roaming.syncStatuses.failed')).toBeNull();
    expect(screen.getByText('roaming.partners.noApprovedRole')).toBeTruthy();
  });
});

describe('suspending and resuming a partner', () => {
  const button = (name: string): HTMLElement | null =>
    screen.queryByRole('button', { name: `roaming.partners.${name}` });
  async function show(status: string): Promise<void> {
    getMock.mockResolvedValue({ ...PARTNER, status });
    patchMock.mockResolvedValue({});
    renderAt('/p/opr_1', <RoamingPartnerDetail />, '/p/:id');
    await screen.findByRole('heading', { name: 'Peer' });
  }

  it.each([
    ['connected', 'suspend', 'suspendDescription', 'suspended'],
    ['suspended', 'resume', 'resumeDescription', 'connected'],
  ])('a %s partner: %s asks first, then sends the status', async (status, action, text, sent) => {
    await show(status);
    fireEvent.click(button(action) as HTMLElement);
    expect(await screen.findByText(`roaming.partners.${text}`)).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
    const [, confirm] = screen.getAllByRole('button', { name: `roaming.partners.${action}` });
    fireEvent.click(confirm ?? (button(action) as HTMLElement));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledExactlyOnceWith('/v1/ocpi/partners/opr_1', {
        status: sent,
      });
    });
  });

  it.each(['pending', 'disconnected'])('offers neither for a %s partner', async (status) => {
    await show(status);
    expect(button('suspend')).toBeNull();
    expect(button('resume')).toBeNull();
    expect(button('register')).not.toBeNull();
  });

  it('a suspended partner is resumed, never registered', async () => {
    await show('suspended');
    expect(button('register')).toBeNull();
    expect(button('newRegistrationToken')).toBeNull();
  });

  it('needs roaming:write', async () => {
    canWrite.value = false;
    await show('connected');
    expect(button('suspend')).toBeNull();
  });
});
