// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, perms, toastMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  perms: new Set<string>(),
  toastMock: vi.fn(),
}));

vi.mock('@/components/station/StationFaultList', () => ({ StationFaultList: () => null }));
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
  vendorName: 'ABL',
  model: 'EM4-MASTER',
  serialNumber: 'SN-0001',
  firmwareVersion: '2.4.1',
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

function renderTab(
  simEnabled: boolean,
  station: Record<string, unknown> = STATION,
  features: Record<string, unknown> = {},
): void {
  apiMock.get.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/v1/portal/features'
        ? features
        : url.endsWith('/images')
          ? []
          : { data: [], total: 0 },
    ),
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
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationInfoTab station hardware fields', () => {
  it.each([0, 8])(
    'shows vendor, model, serial number and firmware as plain fields with %i units',
    (unitCount) => {
      renderTab(false, { ...STATION, unitCount });
      expect(screen.queryByTestId('ocpp-endpoint-group')).toBeNull();
      expect(screen.queryByText('stationUnits.ocppEndpoint')).toBeNull();
      expect(screen.queryByText('stationUnits.ocppEndpointHelp')).toBeNull();
      for (const label of ['stations.vendor', 'stations.model', 'stations.serialNumber']) {
        expect(screen.getAllByText(label)).toHaveLength(1);
      }
      expect(screen.getByText('stations.firmware')).toBeTruthy();
      expect(screen.getByText('ABL')).toBeTruthy();
      expect(screen.getByText('EM4-MASTER')).toBeTruthy();
      expect(screen.getByText('SN-0001')).toBeTruthy();
      expect(screen.getByText('2.4.1')).toBeTruthy();
    },
  );
});

describe('StationInfoTab emptied fields', () => {
  it('clears an emptied model and serial number', async () => {
    perms.add('stations:write');
    renderTab(false);
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    for (const label of ['stations.model', 'stations.serialNumber']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: ' ' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/stations/st1', {
        model: null,
        serialNumber: null,
      });
    });
  });
});

describe('StationInfoTab Uses Station Units checkbox', () => {
  it('hides the checkbox while Enable Station Units is off for a station without units', async () => {
    perms.add('stations:write');
    renderTab(false, { ...STATION, usesUnits: false }, { stationUnitsEnabled: false });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith('/v1/portal/features');
    });
    expect(screen.queryByRole('checkbox', { name: 'stations.usesUnits' })).toBeNull();
  });

  it('shows the checkbox, unchecked, while Enable Station Units is on', async () => {
    perms.add('stations:write');
    renderTab(false, { ...STATION, usesUnits: false }, { stationUnitsEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    const checkbox = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: 'stations.usesUnits',
    });
    expect(checkbox.checked).toBe(false);
  });

  it('sends the checkbox only when it changed, and shows the refusal of a station with units', async () => {
    perms.add('stations:write');
    renderTab(false, { ...STATION, usesUnits: true, unitCount: 8 });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox', { name: 'stations.usesUnits' });
    expect(checkbox.checked).toBe(true);
    fireEvent.submit(checkbox.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalled();
    });
    expect(apiMock.patch.mock.calls[0]?.[1]).not.toHaveProperty('usesUnits');

    apiMock.patch.mockReset();
    apiMock.patch.mockRejectedValue(
      new ApiError(409, { error: 'Delete the units first', code: 'STATION_UNITS_IN_USE' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
    const again = screen.getByRole<HTMLInputElement>('checkbox', { name: 'stations.usesUnits' });
    fireEvent.click(again);
    fireEvent.submit(again.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/stations/st1',
        expect.objectContaining({ usesUnits: false }),
      );
    });
    expect(await screen.findByText('Delete the units first')).toBeTruthy();
  });
});

describe('StationInfoTab model and serial number the station reported', () => {
  it('keeps both editable before the first boot', () => {
    perms.add('stations:write');
    renderTab(false, { ...STATION, modelReported: false, serialNumberReported: false });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    expect(screen.getByLabelText<HTMLInputElement>('stations.model').disabled).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>('stations.serialNumber').disabled).toBe(false);
    expect(screen.queryByText('stations.reportedFieldsNote')).toBeNull();
    expect(screen.queryByText('stations.reportedModelNote')).toBeNull();
  });

  it('locks a reported model and keeps an unreported serial number editable, and sends neither locked field', async () => {
    perms.add('stations:write');
    renderTab(false, { ...STATION, modelReported: true, serialNumberReported: false });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    const model = screen.getByLabelText<HTMLInputElement>('stations.model');
    const serial = screen.getByLabelText<HTMLInputElement>('stations.serialNumber');
    expect(model.disabled).toBe(true);
    expect(serial.disabled).toBe(false);
    expect(screen.getByText('stations.reportedModelNote')).toBeTruthy();
    fireEvent.change(serial, { target: { value: 'SN-LABEL' } });
    fireEvent.submit(serial.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalled();
    });
    const body = apiMock.patch.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('model');
    expect(body['serialNumber']).toBe('SN-LABEL');
  });

  it('locks both when the boot reported a serial number', () => {
    perms.add('stations:write');
    renderTab(false, { ...STATION, modelReported: true, serialNumberReported: true });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    expect(screen.getByLabelText<HTMLInputElement>('stations.serialNumber').disabled).toBe(true);
    expect(screen.getByText('stations.reportedFieldsNote')).toBeTruthy();
  });
});

// Marking a real station as a simulator asks first.
describe('StationInfoTab simulator checkbox', () => {
  it('asks before marking a real station as a simulator, and saves only on confirm', async () => {
    perms.add('stations:write');
    renderTab(false, STATION);
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'stations.isSimulator',
    });
    fireEvent.click(checkbox);
    fireEvent.submit(checkbox.closest('form') as HTMLFormElement);
    expect(await screen.findByText('stations.adoptSimulatorTitle')).toBeTruthy();
    expect(apiMock.patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'stations.adoptSimulatorConfirm' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalled();
    });
    expect(apiMock.patch.mock.calls[0]?.[1]).toMatchObject({ isSimulator: true });
  });

  it('saves a simulator station without asking', async () => {
    perms.add('stations:write');
    renderTab(false, { ...STATION, isSimulator: true });
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'stations.isSimulator',
    });
    fireEvent.submit(checkbox.closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalled();
    });
    expect(screen.queryByText('stations.adoptSimulatorTitle')).toBeNull();
  });
});

describe('StationInfoTab delete refused as the station has records now', () => {
  it('turns Delete Station off at once and says why', async () => {
    perms.add('stations:write');
    apiMock.delete.mockRejectedValue(
      new ApiError(409, { error: 'x', code: 'STATION_HAS_RECORDS' }),
    );
    renderTab(false, { ...STATION, deletable: true });
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    const dialog = screen.getByRole('dialog');
    const remove = (): HTMLButtonElement =>
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'stations.deleteStation' });
    fireEvent.click(remove());
    expect(await screen.findAllByText('stations.deleteNoLongerPossible')).not.toHaveLength(0);
    expect(remove().disabled).toBe(true);
  });
});
