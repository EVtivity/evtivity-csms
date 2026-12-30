// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key} ${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { OcppDataPlanSettings, planFormFromSettings } from '../OcppDataPlanSettings';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.system:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

function renderSettings(settings: Record<string, unknown> = {}, path = '/settings'): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <OcppDataPlanSettings settings={settings} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  apiMock.put.mockResolvedValue({});
});

function saveButton(index: number): HTMLElement {
  const buttons = screen.getAllByRole('button', { name: /common.save/ });
  const button = buttons.at(index);
  if (button == null) throw new Error('no Save button');
  return button;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('planFormFromSettings', () => {
  it('takes stored values and falls back to the shipped values', () => {
    const form = planFormFromSettings('cellular', {
      'ocpp.cellular.heartbeatInterval': 7200,
      'ocpp.cellular.dc.sampledMeasurands': 'SoC',
    });
    expect(form.heartbeatInterval).toBe('7200');
    expect(form.dcSampledMeasurands).toBe('SoC');
    expect(form.acMeterValueInterval).toBe('300');
    expect(form.clockAlignedInterval).toBe('0');
  });
});

describe('OcppDataPlanSettings', () => {
  it('shows a tab per plan with AC and DC sections', () => {
    renderSettings();
    expect(screen.getByRole('tab', { name: 'dataPlan.plans.wifi_or_wired' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'dataPlan.plans.cellular' })).toBeTruthy();
    expect(screen.getAllByText('dataPlan.settings.acStations').length).toBeGreaterThan(0);
    expect(screen.getAllByText('dataPlan.settings.dcStations').length).toBeGreaterThan(0);
    const dc = screen.getByLabelText<HTMLInputElement>('settings.ocppMeterValueInterval', {
      selector: '#ocpp-wifi_or_wired-dcMeterValueInterval',
    });
    expect(dc.value).toBe('30');
  });

  function type(field: string, value: string): void {
    const input = document.querySelector<HTMLInputElement>(`#ocpp-${field}`);
    if (input == null) throw new Error(`no field ${field}`);
    fireEvent.change(input, { target: { value } });
  }

  it('saves the changed Wi-Fi or wired keys, numbers as numbers', async () => {
    renderSettings({ 'ocpp.heartbeatInterval': 600 });
    type('wifi_or_wired-heartbeatInterval', '300');
    type('wifi_or_wired-dcMeterValueInterval', '20');
    fireEvent.click(saveButton(0));
    await waitFor(() => {
      expect(apiMock.put.mock.calls).toEqual([
        ['/v1/settings/ocpp.heartbeatInterval', { value: 300 }],
        ['/v1/settings/ocpp.dc.meterValueInterval', { value: 20 }],
      ]);
    });
  });

  it('saves the Cellular keys from its own tab, with an idle interval of 0', async () => {
    renderSettings({ 'ocpp.cellular.clockAlignedInterval': 900 }, '/settings?plan=cellular');
    type('cellular-clockAlignedInterval', '0');
    // The hidden Wi-Fi or wired tab stays mounted but is not reachable by role.
    fireEvent.click(saveButton(0));
    await waitFor(() => {
      expect(apiMock.put.mock.calls).toEqual([
        ['/v1/settings/ocpp.cellular.clockAlignedInterval', { value: 0 }],
      ]);
    });
  });

  it('names the measurands OCPP does not know, a missing list and a missing name', () => {
    renderSettings();
    const refused = {
      'Voltage,Kilowatts, Foo': 'dataPlan.settings.measurandsUnknown {"names":"Kilowatts, Foo"}',
      '': 'validation.required',
      'Voltage,,SoC': 'dataPlan.settings.measurandsEmptyItem',
    };
    for (const [list, message] of Object.entries(refused)) {
      type('wifi_or_wired-acSampledMeasurands', list);
      fireEvent.click(saveButton(0));
      expect(screen.getByText(message)).toBeTruthy();
    }
    expect(apiMock.put).not.toHaveBeenCalled();
  });

  it('refuses a value out of range before saving', () => {
    renderSettings();
    const ping = document.querySelector<HTMLInputElement>('#ocpp-wifi_or_wired-csmsPingInterval');
    if (ping == null) throw new Error('no CSMS ping field');
    fireEvent.change(ping, { target: { value: '10' } });
    fireEvent.click(saveButton(0));
    expect(screen.getByText('validation.invalidValue')).toBeTruthy();
    expect(apiMock.put).not.toHaveBeenCalled();
  });
});
