// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The station page action that connects a station through a local controller
// or back to the CSMS, and the station page notices.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, authState, toastMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), post: vi.fn() },
    authState: { permissions: [] as string[] },
    toastMock: vi.fn(),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && Object.keys(opts).length > 0 ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  return {
    ...actual,
    useHasPermission: (perm: string) => authState.permissions.includes(perm),
    useAuth: mockUseAuth({
      useHasPermission: (perm) => authState.permissions.includes(perm),
    }),
  };
});
vi.mock('@/lib/write-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/write-access')>();
  return {
    ...actual,
    useWriteAllowed: (access: unknown) =>
      (Array.isArray(access) ? access : [access]).every(
        (p) => typeof p === 'string' && authState.permissions.includes(p),
      ),
  };
});

import {
  StationLocalControllerAction,
  StationLocalControllerNotice,
  type StationControllerFields,
} from '../StationLocalController';

const STATION: StationControllerFields = {
  id: 'sta_1',
  siteId: 'sit_1',
  kind: 'station',
  ocppProtocol: 'ocpp2.1',
  securityProfile: 2,
  localControllerId: null,
};

function renderAction(station: StationControllerFields): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <StationLocalControllerAction station={station} onChanged={() => undefined} />
        <StationLocalControllerNotice station={station} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  authState.permissions = [];
});

describe('StationLocalControllerAction', () => {
  it('joins the station to the controller picked from its site', async () => {
    authState.permissions = ['stations:read', 'stations:write', 'settings.stationConfig:write'];
    apiMock.get.mockResolvedValue({
      data: [{ id: 'sta_lc', stationId: 'LC01', dnsName: 'lc01.site.example' }],
    });
    apiMock.post.mockResolvedValue({ endpoint: 'sent', lcUrl: 'wss://lc01.site.example/ocpp' });
    renderAction(STATION);

    fireEvent.click(screen.getByRole('button', { name: 'localControllers.station.join' }));
    fireEvent.focus(screen.getByLabelText('localControllers.station.controller'));
    fireEvent.click(await screen.findByRole('option', { name: 'LC01 (lc01.site.example)' }));
    expect(apiMock.get).toHaveBeenCalledWith('/v1/local-controllers?page=1&limit=10&siteId=sit_1');
    const confirm = screen.getAllByRole('button', { name: 'localControllers.station.join' }).at(-1);
    if (confirm == null) throw new Error('no confirm button');
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/local-controllers/sta_lc/members', {
        stationId: 'sta_1',
      });
    });
  });

  it('marks a missing controller and network interface instead of doing nothing', async () => {
    authState.permissions = ['stations:read', 'stations:write', 'settings.stationConfig:write'];
    apiMock.get.mockResolvedValue({ data: [] });
    renderAction({ ...STATION, ocppProtocol: 'ocpp2.0.1' });
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.station.join' }));
    expect(screen.queryByText('validation.selectRequired')).toBeNull();
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'localControllers.station.join' })
        .at(-1) as HTMLElement,
    );
    expect(await screen.findAllByText('validation.selectRequired')).toHaveLength(2);
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('says that the web address follows when the controller never connected (N5)', async () => {
    authState.permissions = ['stations:read', 'stations:write', 'settings.stationConfig:write'];
    apiMock.get.mockResolvedValue({
      data: [{ id: 'sta_lc', stationId: 'LC01', dnsName: 'lc01.site.example' }],
    });
    apiMock.post.mockResolvedValue({ endpoint: 'manual', lcUrl: null });
    renderAction(STATION);
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.station.join' }));
    fireEvent.focus(screen.getByLabelText('localControllers.station.controller'));
    fireEvent.click(await screen.findByRole('option', { name: 'LC01 (lc01.site.example)' }));
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'localControllers.station.join' })
        .at(-1) as HTMLElement,
    );
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'localControllers.station.noAddressYet',
        variant: 'success',
      });
    });
  });

  it.each([
    ['rejected', 'localControllers.station.listRefused'],
    ['unreachable', 'localControllers.station.listNotReached'],
  ])('says what to do when the member list was %s', async (memberList, title) => {
    authState.permissions = ['stations:read', 'stations:write', 'settings.stationConfig:write'];
    apiMock.post.mockResolvedValue({
      endpoint: 'manual',
      csmsUrl: 'wss://csms.example',
      memberList,
    });
    renderAction({ ...STATION, localControllerId: 'sta_lc', localControllerStationId: 'LC01' });
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.station.leave' }));
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'localControllers.station.leave' })
        .at(-1) as HTMLElement,
    );
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({ title, variant: 'warning' });
    });
  });

  it('offers a member a direct connection back to the CSMS', async () => {
    authState.permissions = ['stations:read', 'stations:write', 'settings.stationConfig:write'];
    apiMock.post.mockResolvedValue({ endpoint: 'manual', csmsUrl: 'wss://csms.example' });
    renderAction({ ...STATION, localControllerId: 'sta_lc', localControllerStationId: 'LC01' });

    expect(screen.getByText('LC01')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.station.leave' }));
    const confirm = screen
      .getAllByRole('button', { name: 'localControllers.station.leave' })
      .at(-1);
    if (confirm == null) throw new Error('no confirm button');
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/local-controllers/sta_lc/members/sta_1/remove',
        {},
      );
    });
  });

  // N2: after RebootRequired a restart is what is missing, not another password.
  it.each([
    ['change_required', 'localControllers.station.passwordChangeRequired'],
    ['restart_required', 'localControllers.station.passwordRestartRequired'],
  ])('warns when the leaving station keeps its password: %s (AUTH-L1)', async (password, title) => {
    authState.permissions = ['stations:read', 'stations:write', 'settings.stationConfig:write'];
    apiMock.post.mockResolvedValue({
      endpoint: 'sent',
      csmsUrl: 'wss://csms.example',
      password,
    });
    renderAction({ ...STATION, localControllerId: 'sta_lc', localControllerStationId: 'LC01' });
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.station.leave' }));
    const confirm = screen
      .getAllByRole('button', { name: 'localControllers.station.leave' })
      .at(-1);
    if (confirm == null) throw new Error('no confirm button');
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title,
        variant: 'warning',
      });
    });
  });

  it('shows nothing for profile 1, for a controller and without the station configuration permission', () => {
    authState.permissions = ['stations:read', 'stations:write', 'settings.stationConfig:write'];
    renderAction({ ...STATION, securityProfile: 1 });
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    renderAction({ ...STATION, kind: 'local_controller' });
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    authState.permissions = ['stations:write'];
    renderAction(STATION);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('warns about a station that reported a LocalController component', () => {
    renderAction({ ...STATION, localControllerReportedAt: '2026-12-15T10:00:00Z' });
    expect(screen.getByText('localControllers.station.unregisteredTitle')).toBeTruthy();
    // No stations:write: no clear action.
    expect(screen.queryByRole('button', { name: 'localControllers.station.clearFlag' })).toBeNull();
    expect(
      screen.getByText('localControllers.station.unregisteredDescriptionReadOnly'),
    ).toBeTruthy();
  });

  it('clears the flag after a confirmation (CSMS review L3)', async () => {
    authState.permissions = ['stations:write'];
    apiMock.post.mockResolvedValue({ cleared: true });
    renderAction({ ...STATION, localControllerReportedAt: '2026-12-15T10:00:00Z' });
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.station.clearFlag' }));
    expect(screen.getByText('localControllers.station.clearFlagDescription')).toBeTruthy();
    const confirm = screen
      .getAllByRole('button', { name: 'localControllers.station.clearFlag' })
      .at(-1);
    if (confirm == null) throw new Error('no confirm button');
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/local-controllers/flagged-stations/sta_1/clear',
        {},
      );
    });
  });
});

describe('a charger that does not report its highest stack level', () => {
  it('is told on the page of a member station only', () => {
    const member = { ...STATION, localControllerId: 'sta_lc', localControllerStationId: 'LC01' };
    renderAction({ ...member, stackLevelUnknown: true });
    expect(screen.getByTestId('lc-stack-level').textContent).toContain(
      'localControllers.stackLevelUnknown',
    );
    cleanup();
    renderAction({ ...member, stackLevelUnknown: false });
    expect(screen.queryByTestId('lc-stack-level')).toBeNull();
    cleanup();
    renderAction({ ...STATION, stackLevelUnknown: true });
    expect(screen.queryByTestId('lc-stack-level')).toBeNull();
  });
});
