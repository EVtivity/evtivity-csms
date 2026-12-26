// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock, patchMock, canWrite } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  patchMock: vi.fn(),
  canWrite: { value: true },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: getMock, post: postMock, patch: patchMock, delete: vi.fn() },
  getApiErrorFieldDetails: () => ({}),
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
  usePaginatedQuery: () => ({ data: [], page: 1, totalPages: 1, setPage: vi.fn() }),
}));
vi.mock('@/components/EntityHistoryTab', () => ({ EntityHistoryTab: () => null }));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));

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
    expect(await screen.findByText('roaming.partners.registerFailed')).toBeTruthy();
    expect(patchMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_1', {
      partnerRegistrationToken: 'token-c',
    });
    expect(postMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_1/register', {});
    vi.useRealTimers();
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

describe('suspending and resuming a partner', () => {
  const button = (name: string): HTMLElement | null =>
    screen.queryByRole('button', { name: `roaming.partners.${name}` });
  async function show(status: string): Promise<void> {
    getMock.mockResolvedValue({ ...PARTNER, status });
    patchMock.mockResolvedValue({});
    renderAt('/p/opr_1', <RoamingPartnerDetail />, '/p/:id');
    await screen.findByText('Peer');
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
