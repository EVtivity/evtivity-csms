// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, access } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn() },
  access: { canRead: true, canWrite: true },
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; template?: string }) =>
      options?.count != null
        ? `${key}:${String(options.count)}`
        : key.endsWith('templateGone')
          ? `${key}:${options?.template ?? ''}`
          : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) =>
      permission === 'settings.stationConfig:read' ? access.canRead : access.canWrite,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/navigation/route-access', () => ({ useCanOpenPath: () => () => true }));

import { ApiError } from '@/lib/api';
import { StationConfigDrift } from '../StationConfigDrift';

const HEARTBEAT = {
  templateId: 'ctm_1',
  templateName: 'Depot defaults',
  component: 'OCPPCommCtrlr',
  variable: 'RetryBackOffWaitMinimum',
  variableInstance: null,
  expectedValue: '300',
  actualValue: '60',
};
const TIMEOUT_NOT_READ = {
  ...HEARTBEAT,
  templateId: 'ctm_2',
  templateName: 'Site defaults',
  variable: 'MessageTimeout',
  variableInstance: 'Default',
  expectedValue: '30',
  actualValue: null,
};

function setup(ocppProtocol = 'ocpp2.1', isOnline = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <StationConfigDrift stationId="sta_1" ocppProtocol={ocppProtocol} isOnline={isOnline} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return { client, ...view };
}

function cells(row: number): (string | null)[] {
  const tr = screen.getAllByRole('row')[row];
  return [...(tr?.querySelectorAll('td') ?? [])].map((td) => td.textContent);
}

beforeEach(() => {
  access.canRead = true;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationConfigDrift', () => {
  it('lists each difference with both values and its template', async () => {
    apiMock.get.mockResolvedValue([HEARTBEAT]);
    setup();
    expect(await screen.findByText('stations.configDrift.different:1')).toBeTruthy();
    expect(screen.queryByText(/notReportedCount/)).toBeNull();
    expect(cells(1)).toEqual([
      'OCPPCommCtrlr',
      'RetryBackOffWaitMinimum',
      '300',
      '60',
      'Depot defaults',
    ]);
    expect(screen.getByRole('link').getAttribute('href')).toBe('/station-configurations/ctm_1');
    expect(screen.getByText('stations.configDrift.description')).toBeTruthy();
    expect(apiMock.get).toHaveBeenCalledWith('/v1/stations/sta_1/config-drift');
  });

  it('sends the template of a difference to this station only, and links to the answer', async () => {
    apiMock.get.mockResolvedValue([HEARTBEAT, TIMEOUT_NOT_READ]);
    apiMock.post.mockResolvedValue({ success: true, pushId: 'ctp_1' });
    setup();
    const buttons = await screen.findAllByRole('button', { name: /configDrift\.send/ });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0] as HTMLElement);
    const link = await screen.findByText('stations.configDrift.sentResult');
    expect(link.closest('a')?.getAttribute('href')).toBe('/station-configuration-pushes/ctp_1');
    expect(apiMock.post).toHaveBeenCalledWith('/v1/config-templates/ctm_1/push', {
      stationId: 'sta_1',
    });
  });

  it('says that nothing was sent when no station took the template', async () => {
    apiMock.get.mockResolvedValue([HEARTBEAT]);
    apiMock.post.mockResolvedValue({ success: true, pushId: '' });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: /configDrift\.send/ }));
    expect(await screen.findByText('stations.configDrift.notSent')).toBeTruthy();
    expect(screen.queryByText('stations.configDrift.sentResult')).toBeNull();
  });

  it('names the template that is gone', async () => {
    apiMock.get.mockResolvedValue([HEARTBEAT, TIMEOUT_NOT_READ]);
    apiMock.post.mockRejectedValue(new ApiError(404, { error: 'x', code: 'TEMPLATE_NOT_FOUND' }));
    setup();
    const buttons = await screen.findAllByRole('button', { name: /configDrift\.send/ });
    fireEvent.click(buttons[1] as HTMLElement);
    expect(await screen.findByText('stations.configDrift.templateGone:Site defaults')).toBeTruthy();
  });

  it('cannot send to an offline station and says why', async () => {
    apiMock.get.mockResolvedValue([HEARTBEAT]);
    setup('ocpp2.1', false);
    const button = await screen.findByRole('button', { name: /configDrift\.send/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('stations.configDrift.sendOffline')).toBeTruthy();
  });

  it('counts a setting the CSMS never read as not reported, not as a difference', async () => {
    apiMock.get.mockResolvedValue([HEARTBEAT, TIMEOUT_NOT_READ]);
    setup();
    expect(await screen.findByText('stations.configDrift.different:1')).toBeTruthy();
    expect(screen.getByText('stations.configDrift.notReportedCount:1')).toBeTruthy();
    expect(cells(2)).toEqual([
      'OCPPCommCtrlr',
      'MessageTimeout (Default)',
      '30',
      'stations.configDrift.notReported',
      'Site defaults',
    ]);
  });

  it('names no difference when every listed setting is only not reported', async () => {
    apiMock.get.mockResolvedValue([TIMEOUT_NOT_READ]);
    setup();
    expect(await screen.findByText('stations.configDrift.notReportedCount:1')).toBeTruthy();
    expect(screen.queryByText(/configDrift\.different/)).toBeNull();
  });

  it('leaves the component out for an OCPP 1.6 station', async () => {
    apiMock.get.mockResolvedValue([{ ...HEARTBEAT, component: '' }]);
    setup('ocpp1.6');
    await screen.findByText('stations.configDrift.different:1');
    expect(cells(1)).toEqual(['RetryBackOffWaitMinimum', '300', '60', 'Depot defaults']);
  });

  it('shows nothing when nothing differs', async () => {
    apiMock.get.mockResolvedValue([]);
    const { client, container } = setup();
    await waitFor(() => {
      expect(client.isFetching()).toBe(0);
    });
    expect(apiMock.get).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe('');
  });

  it('shows nothing and asks nothing without the permission', () => {
    access.canRead = false;
    const { container } = setup();
    expect(container.innerHTML).toBe('');
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it('shows a load error with a retry', async () => {
    apiMock.get.mockRejectedValueOnce(new Error('down')).mockResolvedValue([HEARTBEAT]);
    setup();
    fireEvent.click(await screen.findByText('common.retry'));
    expect(await screen.findByText('stations.configDrift.different:1')).toBeTruthy();
  });

  it('refreshes with the Configurations tab', async () => {
    apiMock.get.mockResolvedValue([HEARTBEAT]);
    const { client, container } = setup();
    await screen.findByText('stations.configDrift.different:1');
    apiMock.get.mockResolvedValue([]);
    await client.invalidateQueries({ queryKey: ['stations', 'sta_1', 'configurations'] });
    await waitFor(() => {
      expect(container.innerHTML).toBe('');
    });
  });
});
