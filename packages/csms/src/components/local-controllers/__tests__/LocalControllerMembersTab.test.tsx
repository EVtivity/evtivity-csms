// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Add Member on the Members tab: what an OCPP 2.0.1 station needs, and what the
// tab says about a member list the controller did not take.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn() },
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { LocalControllerMembersTab } from '../LocalControllerMembersTab';
import type { LocalControllerDetail } from '../local-controller-types';

const station = (id: string, ocppProtocol: string, isOnline: boolean) => ({
  id,
  stationId: id.toUpperCase(),
  isOnline,
  ocppProtocol,
  securityProfile: 2,
  circuitId: null,
});

async function setup(): Promise<HTMLSelectElement> {
  apiMock.get.mockResolvedValue([
    station('new21', 'ocpp2.1', true),
    station('new201', 'ocpp2.0.1', true),
    station('off201', 'ocpp2.0.1', false),
  ]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LocalControllerMembersTab
          controller={
            { id: 'sta_lc', isOnline: true, members: [] } as unknown as LocalControllerDetail
          }
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('option', { name: 'NEW201' });
  return screen.getByLabelText('localControllers.members.station');
}

const choose = (select: HTMLElement, value: string): void => {
  fireEvent.change(select, { target: { value } });
};
const add = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'localControllers.members.add' }));
};
const interfaceField = (): HTMLElement | null =>
  screen.queryByLabelText('localControllers.station.interface');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LocalControllerMembersTab', () => {
  it('asks a connected OCPP 2.0.1 station for its network interface and sends it', async () => {
    apiMock.post.mockResolvedValue({ endpoint: 'sent', lcUrl: null, memberList: 'accepted' });
    const select = await setup();
    choose(select, 'new201');
    add();
    expect(await screen.findByText('validation.selectRequired')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();

    choose(interfaceField() as HTMLElement, 'Wired0');
    add();
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/local-controllers/sta_lc/members', {
        stationId: 'new201',
        ocppInterface: 'Wired0',
      });
    });
    await waitFor(() => {
      expect(interfaceField()).toBeNull();
    });
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  it('does not ask a station of another version or one that is offline', async () => {
    apiMock.post.mockResolvedValue({ endpoint: 'manual', lcUrl: null, memberList: 'accepted' });
    const select = await setup();
    choose(select, 'new21');
    expect(interfaceField()).toBeNull();
    choose(select, 'off201');
    expect(interfaceField()).toBeNull();
    add();
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/local-controllers/sta_lc/members', {
        stationId: 'off201',
      });
    });
  });

  it.each([
    ['rejected', 'localControllers.station.listRefused'],
    ['unreachable', 'localControllers.station.listNotReached'],
  ])('says what to do when the member list was %s', async (memberList, title) => {
    apiMock.post.mockResolvedValue({ endpoint: 'manual', lcUrl: 'wss://lc.example', memberList });
    const select = await setup();
    choose(select, 'off201');
    add();
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({ title, variant: 'warning' });
    });
  });
});
