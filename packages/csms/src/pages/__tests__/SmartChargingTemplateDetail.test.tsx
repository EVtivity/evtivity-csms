// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { apiMock, toastMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { apiMock: { get: vi.fn(), post: vi.fn(), patch: vi.fn() }, toastMock: vi.fn() };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { ConfigTemplatePushDetail } from '../ConfigTemplatePushDetail';
import { SmartChargingPushDetail } from '../SmartChargingPushDetail';
import { SmartChargingTemplateDetail } from '../SmartChargingTemplateDetail';

const template = {
  id: 'cpt_1',
  name: 'Night',
  description: null,
  ocppVersion: '2.1',
  profilePurpose: 'TxDefaultProfile',
  profileKind: 'Absolute',
  recurrencyKind: null,
  profileId: 100,
  stackLevel: 0,
  evseId: 0,
  chargingRateUnit: 'W',
  schedulePeriods: [{ startPeriod: 0, limit: 11000 }],
  startSchedule: '2026-12-01T00:00:00Z',
  duration: null,
  validFrom: null,
  validTo: null,
  targetFilter: { siteId: 'sit_1' },
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const push = {
  id: 'psh_1',
  templateId: 'cpt_1',
  status: 'completed',
  stationCount: 2,
  acceptedCount: 0,
  rejectedCount: 0,
  failedCount: 0,
  pendingCount: 0,
  createdAt: '2026-12-01T00:00:00Z',
  stations: [],
  stationsTotal: 2,
};

let stored: Record<string, unknown>;

beforeEach(() => {
  stored = template;
  useAuth.setState({
    permissions: permissionCatalog.defaultsFor('admin'),
    hasAllSiteAccess: true,
  });
  apiMock.get.mockImplementation((path: string) => {
    if (path === '/v1/smart-charging/templates/cpt_1') return Promise.resolve(stored);
    if (path === '/v1/smart-charging/filter-options') {
      return Promise.resolve({ sites: [{ id: 'sit_1', name: 'Depot' }], vendors: [], models: [] });
    }
    if (path.includes('pushes/psh_1')) return Promise.resolve(push);
    return Promise.resolve({ data: [], total: 0 });
  });
  apiMock.post.mockResolvedValue({ success: true, pushId: '' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderAt(path: string): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/smart-charging/:id" element={<SmartChargingTemplateDetail />} />
          <Route path="/profile-push/:pushId" element={<SmartChargingPushDetail />} />
          <Route path="/configuration-push/:pushId" element={<ConfigTemplatePushDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('smart charging template', () => {
  it.each([
    ['smartCharging.push', 'push'],
    ['smartCharging.clearFromStations', 'clear'],
  ])('%s says that nothing was sent when no station is online', async (label, action) => {
    renderAt('/smart-charging/cpt_1');
    fireEvent.click(await screen.findByRole('button', { name: label }));
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button', { name: label });
    fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'smartCharging.nothingSent',
          description: 'smartCharging.nothingSentDescription',
        }),
      );
    });
    expect(apiMock.post).toHaveBeenCalledWith(`/v1/smart-charging/templates/cpt_1/${action}`, {});
  });

  it('names a schedule without time slots as one', async () => {
    stored = { ...template, schedulePeriods: [] };
    renderAt('/smart-charging/cpt_1');
    expect(await screen.findByText('smartCharging.noTimeSlots')).toBeTruthy();
  });

  it('shows the history only with audit:read', async () => {
    renderAt('/smart-charging/cpt_1');
    // The heading of the section and the title of its card.
    expect((await screen.findAllByText('audit.history')).length).toBeGreaterThan(0);
    cleanup();
    useAuth.setState({ permissions: ['settings.smartCharging:read'] });
    renderAt('/smart-charging/cpt_1');
    expect((await screen.findAllByText('Night')).length).toBeGreaterThan(0);
    expect(screen.queryByText('audit.history')).toBeNull();
  });

  it('asks a person of one site for the site, like the create form', async () => {
    useAuth.setState({ hasAllSiteAccess: false });
    renderAt('/smart-charging/cpt_1');
    fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
    const site = screen.getByLabelText('configTemplates.site');
    fireEvent.change(site, { target: { value: '' } });
    fireEvent.submit(site.closest('form') as HTMLFormElement);
    expect(screen.getByText('validation.selectRequired')).toBeTruthy();
    expect(apiMock.patch).not.toHaveBeenCalled();
  });

  it.each(['/profile-push/psh_1', '/configuration-push/psh_1'])(
    '%s says that the stations of the push were deleted',
    async (path) => {
      renderAt(path);
      expect(await screen.findByText('smartCharging.pushStationsDeleted')).toBeTruthy();
      // No result is left to count: a bar would stay empty for ever.
      expect(screen.queryByRole('progressbar')).toBeNull();
    },
  );
});
