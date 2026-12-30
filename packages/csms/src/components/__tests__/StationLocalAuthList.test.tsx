// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock, toastMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {}
  return { api: { get: getMock, post: postMock }, ApiError };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({ formatDateTime: (value: string) => value }));

import { StationLocalAuthList } from '../StationLocalAuthList';

function renderList(isOnline: boolean): void {
  getMock.mockResolvedValue({
    data: [],
    total: 0,
    localVersion: 1,
    stationVersion: 1,
    lastSyncAt: null,
    lastModifiedAt: null,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <StationLocalAuthList stationId="sta_1" isOnline={isOnline} timezone="UTC" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationLocalAuthList', () => {
  it('shows Push to Station as the primary button with the upload icon, the same height as Add Tokens', () => {
    renderList(true);
    const push = screen.getByRole('button', { name: 'stations.pushToStation' });
    const add = screen.getByRole('button', { name: 'stations.addTokens' });
    expect(push.className).toContain('bg-primary');
    expect(push.className).not.toContain('border-control');
    expect(push.querySelector('svg.lucide-upload')).not.toBeNull();
    expect(push.className).toContain('h-10');
    expect(add.className).toContain('h-10');
    expect(push.hasAttribute('disabled')).toBe(false);
  });

  it('says that Add Tokens shows only a part of the tokens', async () => {
    renderList(true);
    getMock.mockResolvedValue({
      data: [{ id: 'dtk_1', idToken: 'QA-1', tokenType: 'ISO14443', driverName: null }],
      total: 60,
    });
    fireEvent.click(screen.getByRole('button', { name: 'stations.addTokens' }));
    expect(await screen.findByText('stations.moreTokensHint')).toBeTruthy();
  });

  const ENTRY = {
    id: 5,
    driverTokenId: 'dtk_1',
    idToken: 'QA-1',
    tokenType: 'ISO14443',
    authStatus: 'Accepted',
    addedAt: '2026-10-01T10:00:00.000Z',
    pushedAt: null,
    driverName: null,
  };

  it('keeps the question open until the entry is removed, then reads the list again, also after a refusal', async () => {
    getMock.mockResolvedValue({ entries: [ENTRY], total: 1, localVersion: 1 });
    let refuse: (err: Error) => void = () => undefined;
    postMock.mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject;
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <StationLocalAuthList stationId="sta_1" isOnline timezone="UTC" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'stations.removeEntry' }));
    const dialog = screen.getByRole('dialog', { name: 'stations.removeEntry' });
    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'stations.removeEntry',
    );
    if (confirm == null) throw new Error('confirm button not found');
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(confirm.disabled).toBe(true);
    });
    const reads = getMock.mock.calls.length;
    refuse(new Error('gone'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'stations.removeEntry' })).toBeNull();
    });
    await waitFor(() => {
      expect(getMock.mock.calls.length).toBeGreaterThan(reads);
    });
  });

  it('disables Push to Station while the station is offline', () => {
    renderList(false);
    const push = screen.getByRole('button', { name: 'stations.pushToStation' });
    expect(push.hasAttribute('disabled')).toBe(true);
  });
});
