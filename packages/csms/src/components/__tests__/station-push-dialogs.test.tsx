// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The push dialogs of the station page: what a configuration template push that
// needs a restart says, the reboot question, what the charging profile push says
// on a station load management controls, and why a composite schedule failed.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => ({ apiMock: { get: vi.fn(), post: vi.fn() } }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, opts?: { stationId?: string }) =>
      key.startsWith('errors.')
        ? `translated ${key}`
        : opts?.stationId != null
          ? `${key}:${opts.stationId}`
          : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
const { access } = vi.hoisted(() => ({ access: { canPush: true } }));
vi.mock('@/lib/ocpp-command-access', () => ({
  useCanSendOcppCommand: () => () => access.canPush,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { StationChargingProfilesTab } from '../StationChargingProfilesTab';
import { StationConfigurationsTab } from '../StationConfigurationsTab';

function show(tab: React.JSX.Element): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{tab}</QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function pushConfiguration(results: { variable: string; status: string }[]) {
  apiMock.get.mockImplementation((url: string) =>
    Promise.resolve(
      url.startsWith('/v1/config-templates')
        ? { data: [{ id: 'ctm_1', name: 'Depot', ocppVersion: '2.1', stationId: null }], total: 1 }
        : { data: [], total: 0 },
    ),
  );
  apiMock.post.mockResolvedValue({
    success: results.every((r) => r.status === 'Accepted' || r.status === 'RebootRequired'),
    results: results.map((r) => ({ component: 'OCPPCommCtrlr', ...r })),
  });
  show(
    <StationConfigurationsTab
      stationId="sta_1"
      stationOcppId="CS-0001"
      isOnline
      ocppProtocol="ocpp2.1"
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'stations.pushConfiguration' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.focus(within(dialog).getByLabelText('stations.selectConfigTemplate'));
  fireEvent.click(await within(dialog).findByRole('option', { name: 'Depot' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'stations.pushConfiguration' }));
  await within(dialog).findByText('stations.pushConfigResult:');
  return dialog;
}

describe('Push Configuration', () => {
  it('asks for no templates without the permission to push them', async () => {
    access.canPush = false;
    try {
      apiMock.get.mockResolvedValue({ data: [], total: 0 });
      show(
        <StationConfigurationsTab
          stationId="sta_1"
          stationOcppId="CS-0001"
          isOnline
          ocppProtocol="ocpp2.1"
        />,
      );
      await waitFor(() => {
        expect(apiMock.get).toHaveBeenCalled();
      });
      expect(apiMock.get.mock.calls.flat().join(' ')).not.toContain('config-templates');
    } finally {
      access.canPush = true;
    }
  });

  it('waits for the restart, offers it and names the station in the question', async () => {
    const dialog = await pushConfiguration([
      { variable: 'RetryBackOffRandomRange', status: 'Accepted' },
      { variable: 'NetworkTimeout', status: 'RebootRequired' },
    ]);
    // The result and the value that waits, in words (`states.reboot_required`).
    expect(within(dialog).getAllByText('states.reboot_required')).toHaveLength(2);
    expect(within(dialog).queryByText('configTemplates.rejected')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.rebootStation' }));
    expect(screen.getByText('stations.confirmRebootStation:CS-0001')).toBeTruthy();
    // Nothing restarted the station by itself.
    expect(apiMock.post).toHaveBeenCalledTimes(1);
  });

  it('searches every template the station can take', async () => {
    await pushConfiguration([{ variable: 'NetworkTimeout', status: 'Accepted' }]);
    expect(apiMock.get).toHaveBeenCalledWith(
      '/v1/config-templates?page=1&limit=10&forStation=sta_1&ocppVersion=2.1',
    );
    expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/sta_1/configurations/push', {
      templateId: 'ctm_1',
    });
  });

  it('starts with the template of the station', async () => {
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.startsWith('/v1/config-templates')
          ? [{ id: 'ctm_own', name: 'Its own', stationId: 'sta_1' }]
          : [],
        total: 1,
      }),
    );
    show(
      <StationConfigurationsTab
        stationId="sta_1"
        stationOcppId="CS-0001"
        isOnline
        ocppProtocol="ocpp1.6"
      />,
    );
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith(
        '/v1/config-templates?forStation=sta_1&ocppVersion=1.6&limit=1',
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: 'stations.pushConfiguration' }));
    expect(within(screen.getByRole('dialog')).getByDisplayValue('Its own')).toBeTruthy();
  });

  it('stays rejected when the station refused one value', async () => {
    const dialog = await pushConfiguration([
      { variable: 'NetworkTimeout', status: 'RebootRequired' },
      { variable: 'Unknown', status: 'Rejected' },
    ]);
    expect(within(dialog).getByText('configTemplates.rejected')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'stations.rebootStation' })).toBeNull();
  });
});

function showProfiles(loadManaged: boolean): void {
  apiMock.get.mockResolvedValue({ data: [], total: 0, loadManaged });
  show(
    <StationChargingProfilesTab stationId="sta_1" timezone="UTC" isOnline ocppProtocol="ocpp2.1" />,
  );
}

describe('charging profiles of a station', () => {
  it.each([
    [true, 1],
    [false, 0],
  ])('says that load management sets the limits (%s)', async (loadManaged, count) => {
    showProfiles(loadManaged);
    fireEvent.click(await screen.findByRole('button', { name: 'stations.pushChargingProfile' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryAllByText('stations.pushLoadManagedHint')).toHaveLength(count);
  });

  it('searches every charging profile template of the OCPP version', async () => {
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/smart-charging/templates')
          ? { data: [{ id: 'cpt_1', name: 'Night', profilePurpose: 'TxDefaultProfile' }], total: 1 }
          : { data: [], total: 0 },
      ),
    );
    apiMock.post.mockResolvedValue({ success: true, status: 'Accepted' });
    show(
      <StationChargingProfilesTab
        stationId="sta_1"
        timezone="UTC"
        isOnline
        ocppProtocol="ocpp2.1"
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'stations.pushChargingProfile' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.focus(within(dialog).getByLabelText('stations.selectTemplate'));
    fireEvent.click(
      await within(dialog).findByRole('option', { name: 'Night (TxDefaultProfile)' }),
    );
    expect(apiMock.get).toHaveBeenCalledWith(
      '/v1/smart-charging/templates?page=1&limit=10&ocppVersion=2.1&sort=name',
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.pushChargingProfile' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/sta_1/charging-profiles/push', {
        templateId: 'cpt_1',
      });
    });
  });

  it('says why the composite schedule could not be read', async () => {
    showProfiles(false);
    apiMock.post.mockRejectedValue(new ApiError(504, { error: 'x', code: 'STATION_TIMEOUT' }));
    fireEvent.click(await screen.findByRole('button', { name: 'stations.viewComposite' }));
    expect(await screen.findByText('translated errors.STATION_TIMEOUT')).toBeTruthy();
  });
});
