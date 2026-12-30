// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { time?: string }) =>
      values?.time == null ? key : `${key} ${values.time}`,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  useHasPermission: () => true,
}));
vi.mock('@/lib/timezone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/timezone')>()),
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => `[${value}]`,
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));
vi.mock('@/components/back-button', () => ({ BackButton: () => null }));
vi.mock('@/components/copyable-id', () => ({ CopyableId: () => null }));

import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { FirmwareCampaignProgressDetail } from '../FirmwareCampaignProgressDetail';

afterEach(cleanup);

const ACCEPTED = '2026-12-01T10:00:00.000Z';

it('says since when a station that accepted the update has not reported', async () => {
  const station = (id: number, fields: object) => ({
    id,
    stationId: `sta_${String(id)}`,
    stationName: `CS-${String(id)}`,
    status: 'pending',
    errorInfo: null,
    acceptedAt: null,
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...fields,
  });
  getMock.mockResolvedValue({
    id: 'fwc_1',
    name: 'Fall rollout',
    status: 'active',
    createdAt: ACCEPTED,
    updatedAt: ACCEPTED,
    stationsTotal: 4,
    installedCount: 0,
    failedCount: 1,
    stations: [
      station(1, { acceptedAt: ACCEPTED }),
      station(2, {}),
      station(3, { status: 'downloading', acceptedAt: ACCEPTED }),
      station(4, { status: 'failed', errorInfo: 'CommandTimeout' }),
    ],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/c/fwc_1']}>
        <Routes>
          <Route path="/c/:id" element={<FirmwareCampaignProgressDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('CS-1');
  const errors = screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelectorAll('td')[2]?.textContent);
  expect(errors).toEqual([
    `firmwareCampaigns.acceptedNoReport [${ACCEPTED}]`,
    '-',
    '-',
    'firmwareCampaigns.stationErrors.CommandTimeout',
  ]);
});

it.each([true, false])(
  'warns about an abort only with the Abort button (may write: %s)',
  async (write) => {
    useAuth.setState({ permissions: write ? ['settings.firmware:write'] : [] });
    getMock.mockResolvedValue({
      id: 'fwc_1',
      name: 'Fall rollout',
      status: 'active',
      createdAt: ACCEPTED,
      updatedAt: ACCEPTED,
      stationsTotal: 0,
      installedCount: 0,
      failedCount: 0,
      stations: [],
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/c/fwc_1']}>
          <Routes>
            <Route path="/c/:id" element={<FirmwareCampaignProgressDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('firmwareCampaigns.installedStations');
    expect(screen.queryByText('firmwareCampaigns.cancelWarning') != null).toBe(write);
    expect(screen.queryByRole('button', { name: 'common.abort' }) != null).toBe(write);
  },
);

describe('Abort on a campaign that changed meanwhile', () => {
  const run = (status: string) => ({
    id: 'fwc_1',
    name: 'Fall rollout',
    status,
    createdAt: ACCEPTED,
    updatedAt: ACCEPTED,
    stationsTotal: 0,
    installedCount: 0,
    failedCount: 0,
    stations: [],
  });

  async function abort(): Promise<void> {
    useAuth.setState({ permissions: ['settings.firmware:write'] });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/c/fwc_1']}>
          <Routes>
            <Route path="/c/:id" element={<FirmwareCampaignProgressDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'common.abort' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.abort' }));
  }

  it('shows that it is over, without the warning and the Abort button', async () => {
    getMock.mockResolvedValueOnce(run('active')).mockResolvedValue(run('completed'));
    postMock.mockRejectedValue(new ApiError(409, { code: 'CAMPAIGN_NOT_ACTIVE' }));
    await abort();
    expect(await screen.findByText('firmwareCampaigns.statuses.completed')).toBeTruthy();
    expect(screen.queryByText('firmwareCampaigns.cancelWarning')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.abort' })).toBeNull();
  });

  it('shows that it is gone when it was deleted', async () => {
    const gone = new ApiError(404, { error: 'Campaign not found', code: 'CAMPAIGN_NOT_FOUND' });
    getMock.mockResolvedValueOnce(run('active')).mockRejectedValue(gone);
    postMock.mockRejectedValue(gone);
    await abort();
    await waitFor(() => {
      expect(screen.queryByText('firmwareCampaigns.totalStations')).toBeNull();
    });
    expect(screen.getByText('Campaign not found')).toBeTruthy();
  });

  it('reads nothing again when the answer was lost', async () => {
    getMock.mockReset().mockResolvedValue(run('active'));
    postMock.mockRejectedValue(new ApiError(502, null));
    await abort();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalled();
    });
    expect(screen.getByText('firmwareCampaigns.cancelWarning')).toBeTruthy();
    expect(getMock).toHaveBeenCalledTimes(1);
  });
});
