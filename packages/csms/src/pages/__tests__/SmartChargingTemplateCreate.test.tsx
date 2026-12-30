// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { apiMock: { get: vi.fn(), post: vi.fn() } };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { permissionCatalog } from '@evtivity/lib/permissions';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { LoadManagedStationsNote } from '@/components/smart-charging/LoadManagedStationsNote';
import { timeSlotsError } from '@/components/smart-charging/TimeSlotEditor';
import { SmartChargingTemplateCreate } from '../SmartChargingTemplateCreate';

beforeEach(() => {
  useAuth.setState({
    permissions: permissionCatalog.defaultsFor('admin'),
    hasAllSiteAccess: true,
  });
  apiMock.get.mockResolvedValue({ sites: [], vendors: [], models: [], nextProfileId: 101 });
  apiMock.post.mockResolvedValue({ id: 'cpt_1' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderNode(node: React.JSX.Element): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openForm(): Promise<HTMLInputElement> {
  renderNode(<SmartChargingTemplateCreate />);
  const profileId = document.getElementById('sc-profile-id') as HTMLInputElement;
  await waitFor(() => {
    expect(profileId.value).toBe('101');
  });
  fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'Night' } });
  return profileId;
}

const submit = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
};

describe('new smart charging template', () => {
  it('offers the first free profile id and keeps a typed one as typed', async () => {
    const profileId = await openForm();
    fireEvent.change(profileId, { target: { value: '' } });
    expect(profileId.value).toBe('');
    fireEvent.change(profileId, { target: { value: '777' } });
    expect(profileId.value).toBe('777');
  });

  it('needs a first slot at the start of the schedule and different start times', () => {
    const slot = (startPeriod: number) => ({ startPeriod, limit: 1000 });
    const t = ((key: string) => key) as never;
    expect(timeSlotsError([slot(3600)], '2.1', t)).toBe('smartCharging.firstSlotStart');
    expect(timeSlotsError([slot(0), slot(60), slot(60)], '2.1', t)).toBe(
      'smartCharging.sameSlotStart',
    );
    expect(timeSlotsError([slot(60), slot(0)], '2.1', t)).toBeNull();
  });

  it('needs a time slot, and a limit in each one', async () => {
    await openForm();
    submit();
    expect(screen.getByText('smartCharging.timeSlotRequired')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'smartCharging.addTimeSlot' }));
    const limit = screen.getByLabelText<HTMLInputElement>('smartCharging.powerLimit');
    // Never 0 W by default: a schedule nobody filled would stop charging.
    expect(limit.value).toBe('');
    expect(screen.getByText('smartCharging.limitRequired')).toBeTruthy();
    submit();
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(limit, { target: { value: '11000' } });
    submit();
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/smart-charging/templates',
        expect.objectContaining({
          profileId: 101,
          schedulePeriods: [{ startPeriod: 0, limit: 11000, numberPhases: 3 }],
        }),
      );
    });
  });

  it('names every value beyond the limits of the API at its field', async () => {
    await openForm();
    fireEvent.click(screen.getByRole('button', { name: 'smartCharging.addTimeSlot' }));
    fireEvent.change(screen.getByLabelText('smartCharging.powerLimit'), {
      target: { value: '-1000' },
    });
    const type = (id: string, value: string): void => {
      fireEvent.change(document.getElementById(id) as HTMLInputElement, { target: { value } });
    };
    type('sc-name', 'x'.repeat(201));
    type('sc-profile-id', '1000000000');
    type('sc-stack-level', '-1');
    type('sc-evse-id', '2147483648');
    type('sc-duration', '-5');
    submit();
    expect(screen.getByText('validation.maxLength')).toBeTruthy();
    expect(screen.getAllByText('validation.wholeNumberRange')).toHaveLength(4);
    type('sc-name', 'x'.repeat(200));
    type('sc-profile-id', '999999999');
    type('sc-stack-level', '1');
    type('sc-evse-id', '1');
    type('sc-duration', '86400');
    // A limit below 0 discharges the vehicle: OCPP 2.1 only.
    fireEvent.click(screen.getByText('OCPP 1.6'));
    expect(screen.getByText('smartCharging.limitNegative')).toBeTruthy();
    submit();
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('OCPP 2.1'));
    submit();
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/smart-charging/templates',
        expect.objectContaining({ profileId: 999_999_999, duration: 86400 }),
      );
    });
  });

  it('asks for a site when the access to every site ended while the form was open', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(404, { error: 'Template not found', code: 'TEMPLATE_NOT_FOUND' }),
    );
    await openForm();
    fireEvent.click(screen.getByRole('button', { name: 'smartCharging.addTimeSlot' }));
    fireEvent.change(screen.getByLabelText('smartCharging.powerLimit'), {
      target: { value: '11000' },
    });
    submit();
    expect(await screen.findByText('configTemplates.siteNeeded')).toBeTruthy();
    expect(screen.getByLabelText('configTemplates.site').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText('errors.TEMPLATE_NOT_FOUND')).toBeNull();
  });

  it('asks before it saves a limit of 0', async () => {
    await openForm();
    fireEvent.click(screen.getByRole('button', { name: 'smartCharging.addTimeSlot' }));
    fireEvent.change(screen.getByLabelText('smartCharging.powerLimit'), {
      target: { value: '0' },
    });
    submit();
    expect(apiMock.post).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('smartCharging.stopChargingDescription')).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'smartCharging.stopChargingConfirm' }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledTimes(1);
    });
  });
});

describe('LoadManagedStationsNote', () => {
  it('names the stations load management controls, and nothing without one', async () => {
    apiMock.get.mockResolvedValue({ data: [{ id: 'sta_1', stationId: 'CS-1' }], total: 1 });
    renderNode(<LoadManagedStationsNote templateId="cpt_1" />);
    expect(await screen.findByText('smartCharging.loadManagedStations')).toBeTruthy();
    expect(apiMock.get).toHaveBeenCalledWith(
      expect.stringContaining('/matching-stations?loadManaged=true&status=online'),
    );
    cleanup();
    apiMock.get.mockResolvedValue({ data: [], total: 0 });
    renderNode(<LoadManagedStationsNote templateId="cpt_1" />);
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
