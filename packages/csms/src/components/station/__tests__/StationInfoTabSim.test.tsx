// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, perms, toastMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  perms: new Set<string>(),
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (p: string) => perms.has(p),
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      permissions: [...perms, 'sites:read'],
      hasAllSiteAccess: true,
      accessScope: 'sites',
      fleetIds: [],
    }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/components/GoogleMapPicker', () => ({ GoogleMapPicker: () => null }));
vi.mock('../StationAiInsightsRow', () => ({ StationAiInsightsRow: () => null }));

import { ApiError } from '@/lib/api';
import { StationInfoTab } from '../StationInfoTab';

const STATION = {
  id: 'st1',
  stationId: 'CS-1',
  siteId: null,
  vendorName: null,
  model: 'M1',
  serialNumber: null,
  firmwareVersion: null,
  iccid: '8901260000000000001',
  imsi: null,
  availability: 'available',
  onboardingStatus: 'accepted',
  status: 'available',
  isOnline: false,
  isSimulator: false,
  lastHeartbeat: null,
  ocppProtocol: 'ocpp2.1',
  securityProfile: 1,
  hasPassword: true,
  latitude: null,
  longitude: null,
  reservationsEnabled: true,
  siteHoursOfOperation: null,
  siteFreeVendEnabled: false,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
  aiInsightsSuppressedAt: null,
  aiInsightsSuppressedUntil: null,
  aiInsightsSuppressedReason: null,
  aiInsightsSuppressedBy: null,
  aiInsightsSuppressedSource: null,
};

let client: QueryClient;

function renderTab(simEnabled: boolean, station: Record<string, unknown> = STATION): void {
  apiMock.get.mockImplementation((url: string) =>
    url.endsWith('/faults')
      ? Promise.resolve([])
      : Promise.resolve(url.endsWith('/images') ? [] : { data: [], total: 0 }),
  );
  apiMock.patch.mockResolvedValue(STATION);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StationInfoTab
          station={station as never}
          stationId="st1"
          siteTimezone="UTC"
          simEnabled={simEnabled}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.clear();
  perms.add('stations:write');
  perms.add('sims:write');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationInfoTab ICCID and IMSI', () => {
  it('shows neither while both SIM switches are off, and saves without them', async () => {
    renderTab(false);
    expect(screen.queryByText('stations.iccid')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    expect(screen.queryByLabelText('stations.iccid')).toBeNull();
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledTimes(1);
    });
    const body = apiMock.patch.mock.calls[0]?.[1] as Record<string, unknown>;
    expect('iccid' in body).toBe(false);
    expect('imsi' in body).toBe(false);
  });

  it('shows both when a SIM feature is on', () => {
    renderTab(true);
    expect(screen.getByText('stations.iccid')).toBeTruthy();
    expect(screen.getByText('8901260000000000001')).toBeTruthy();
    expect(screen.getByText('stations.imsi')).toBeTruthy();
  });

  it('edits them only with stations:write', () => {
    perms.delete('stations:write');
    renderTab(true);
    expect(screen.queryByRole('button', { name: /common.edit/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /common.remove/ })).toBeNull();
    expect(screen.queryByLabelText('stations.iccid')).toBeNull();
  });

  it('refuses an ICCID that is not 19 or 20 digits and an IMSI over 15 digits', async () => {
    renderTab(true);
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.change(screen.getByLabelText('stations.iccid'), { target: { value: '123' } });
    fireEvent.change(screen.getByLabelText('stations.imsi'), {
      target: { value: '1234567890123456' },
    });
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    expect(await screen.findByText('stations.sim.iccidInvalid')).toBeTruthy();
    expect(screen.getByText('stations.sim.imsiInvalid')).toBeTruthy();
    expect(apiMock.patch).not.toHaveBeenCalled();
  });

  it('sends a changed ICCID with its trailing F, an IMSI, and null for a cleared ICCID', async () => {
    renderTab(true);
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.change(screen.getByLabelText('stations.iccid'), {
      target: { value: '8901260000000000002F' },
    });
    fireEvent.change(screen.getByLabelText('stations.imsi'), { target: { value: '310150123' } });
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledTimes(1);
    });
    expect(apiMock.patch.mock.calls[0]?.[1]).toMatchObject({
      iccid: '8901260000000000002F',
      imsi: '310150123',
    });
    cleanup();
    vi.clearAllMocks();
    renderTab(true);
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.change(screen.getByLabelText('stations.iccid'), { target: { value: '' } });
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledTimes(1);
    });
    const body = apiMock.patch.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body.iccid).toBeNull();
    expect('imsi' in body).toBe(false);
  });

  it('accepts an ICCID with spaces around it and sends it trimmed', async () => {
    renderTab(true);
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.change(screen.getByLabelText('stations.iccid'), {
      target: { value: '  8901260000000000002F ' },
    });
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText('stations.sim.iccidInvalid')).toBeNull();
    expect(apiMock.patch.mock.calls[0]?.[1]).toMatchObject({ iccid: '8901260000000000002F' });
  });

  /** The SIM status the form reads for a person without the right to SIMs. */
  function simStatus(attachment: { confirmedAt: string | null } | null): void {
    const others = apiMock.get.getMockImplementation() as (url: string) => Promise<unknown>;
    apiMock.get.mockImplementation((url: string) =>
      url === '/v1/stations/st1/sim' ? Promise.resolve({ attachment }) : others(url),
    );
  }

  it('locks the ICCID of a confirmed SIM without sims:write, says why and never sends it', async () => {
    perms.delete('sims:write');
    renderTab(true);
    simStatus({ confirmedAt: '2026-10-02T00:00:00Z' });
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    expect(await screen.findByText('stations.sim.iccidConfirmedHint')).toBeTruthy();
    const field = screen.getByLabelText<HTMLInputElement>('stations.iccid');
    expect(field.disabled).toBe(true);
    expect(field.value).toBe(STATION.iccid);
    fireEvent.change(screen.getByLabelText('stations.model'), { target: { value: 'M2' } });
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/stations/st1', { model: 'M2' });
    });
  });

  it('takes an ICCID without sims:write while the SIM is not confirmed', async () => {
    perms.delete('sims:write');
    renderTab(true);
    simStatus({ confirmedAt: null });
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('stations.iccid').disabled).toBe(false);
    });
    expect(screen.queryByText('stations.sim.iccidConfirmedHint')).toBeNull();
  });

  it('leaves an unchanged ICCID out of the save', async () => {
    renderTab(true);
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledTimes(1);
    });
    expect('iccid' in (apiMock.patch.mock.calls[0]?.[1] as Record<string, unknown>)).toBe(false);
  });

  it('shows n/a for a missing ICCID or IMSI', () => {
    renderTab(true, { ...STATION, iccid: null, imsi: null });
    expect(screen.getAllByText('common.na')).toHaveLength(2);
  });

  it('reloads the SIM status after a changed ICCID or IMSI, and only then', async () => {
    renderTab(true);
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.change(screen.getByLabelText('stations.imsi'), { target: { value: '310150123' } });
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['station-sim', 'st1'] });
    });
    cleanup();
    vi.clearAllMocks();
    renderTab(true);
    const unchanged = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(unchanged).toHaveBeenCalledWith({ queryKey: ['stations'] });
    });
    expect(unchanged).not.toHaveBeenCalledWith({ queryKey: ['station-sim', 'st1'] });
  });

  it('says after a save why the entered ICCID was not attached', async () => {
    for (const [value, key] of [
      ['attached_elsewhere', 'attachedElsewhere'],
      ['sim_inactive', 'simInactive'],
      ['attach_conflict', 'attachConflict'],
    ]) {
      renderTab(true);
      apiMock.patch.mockResolvedValue({ ...STATION, simAttachment: value });
      fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
      fireEvent.change(screen.getByLabelText('stations.iccid'), {
        target: { value: '8901260000000000002F' },
      });
      fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith({
          variant: 'warning',
          title: `stations.sim.attachmentResult.${String(key)}`,
        });
      });
      cleanup();
      vi.clearAllMocks();
    }
  });

  it('raises only the saved toast when the ICCID was attached, unchanged or left out', async () => {
    for (const value of ['attached', 'unchanged', 'none', undefined]) {
      renderTab(true);
      apiMock.patch.mockResolvedValue(
        value == null ? STATION : { ...STATION, simAttachment: value },
      );
      fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
      fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
      await waitFor(() => {
        expect(apiMock.patch).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(screen.queryByLabelText('stations.iccid')).toBeNull();
      });
      expect(toastMock).toHaveBeenCalledTimes(1);
      expect(toastMock).toHaveBeenCalledWith({ variant: 'success', title: 'common.saved' });
      cleanup();
      vi.clearAllMocks();
    }
  });

  it('points a Local Controller member to the controller instead of the CSMS address', () => {
    renderTab(false, { ...STATION, localControllerId: 'lc1' });
    expect(screen.getByText('stations.ocppUrlViaController')).toBeTruthy();
    cleanup();
    renderTab(false);
    expect(screen.queryByText('stations.ocppUrlViaController')).toBeNull();
  });

  it('keeps the name of a site that is gone and says so at the field', async () => {
    renderTab(false, { ...STATION, siteId: 'sit_gone', siteName: 'Old Site' });
    apiMock.patch.mockRejectedValue(new ApiError(404, { error: 'x', code: 'SITE_NOT_FOUND' }));
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    expect(screen.getByLabelText<HTMLInputElement>('stations.site').value).toBe('Old Site');
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    expect(await screen.findAllByText('x')).toHaveLength(1);
    expect(screen.getByLabelText<HTMLInputElement>('stations.site').value).toBe('Old Site');
  });

  it('never saves "no site" after the chosen site was deleted', async () => {
    renderTab(false, { ...STATION, siteId: 'sit_1', siteName: 'Old Site' });
    let deleted = false;
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/v1/sites/sit_2') {
        return deleted
          ? Promise.reject(new ApiError(404, { error: 'x', code: 'SITE_NOT_FOUND' }))
          : Promise.resolve({ id: 'sit_2', name: 'New Site' });
      }
      if (url.startsWith('/v1/sites?')) {
        return Promise.resolve({ data: [{ id: 'sit_2', name: 'New Site' }], total: 1 });
      }
      return Promise.resolve([]);
    });
    apiMock.patch.mockRejectedValue(new ApiError(404, { error: 'x', code: 'SITE_NOT_FOUND' }));
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    fireEvent.focus(screen.getByLabelText('stations.site'));
    fireEvent.click(await screen.findByRole('option', { name: /New Site/ }));
    const site = () => screen.getByLabelText<HTMLInputElement>('stations.site');
    const form = site().closest('form') as HTMLFormElement;
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith('/v1/sites/sit_2');
    });

    deleted = true;
    const reads = () => apiMock.get.mock.calls.filter(([url]) => url === '/v1/sites/sit_2').length;
    const before = reads();
    fireEvent.submit(form);
    await waitFor(() => {
      expect(reads()).toBeGreaterThan(before);
    });
    expect(apiMock.patch.mock.calls.map(([, body]) => body as unknown)).toEqual([
      { siteId: 'sit_2' },
    ]);
    expect(await screen.findByText('x')).toBeTruthy();
    expect(site().value).toBe('New Site');

    // The next Save is held back once the picker knows it.
    await waitFor(() => {
      expect(client.getQueryState(['sites', 'sit_2'])?.status).toBe('error');
    });
    fireEvent.submit(form);
    expect(document.activeElement).toBe(site());
    expect(apiMock.patch).toHaveBeenCalledTimes(1);
  });

  it('reloads the SIM lists after a changed ICCID', async () => {
    renderTab(true);
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: /common.edit/ }));
    fireEvent.change(screen.getByLabelText('stations.iccid'), {
      target: { value: '8901260000000000002F' },
    });
    fireEvent.submit(screen.getByLabelText('stations.model').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sims'] });
    });
  });
});
