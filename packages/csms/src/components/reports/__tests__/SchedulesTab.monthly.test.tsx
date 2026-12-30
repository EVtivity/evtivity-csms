// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The day of a monthly schedule (1 to 28, an older day stays), and a list that did not load.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, patchMock } = vi.hoisted(() => ({ getMock: vi.fn(), patchMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get: getMock, post: vi.fn(), patch: patchMock, delete: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-report-types', async (original) => {
  const types = [
    { type: 'revenue', formats: ['csv'], filters: [] },
    { type: 'sessions', formats: ['csv'], filters: ['driverId'] },
  ];
  return {
    ...(await original<typeof import('@/hooks/use-report-types')>()),
    useReportTypes: () => ({ all: types, offered: types, schedulable: types, isError: false }),
  };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { SchedulesTab } from '../SchedulesTab';

function renderTab(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <SchedulesTab />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SchedulesTab', () => {
  it('keeps day 31 of an older schedule and refuses a new day after 28', async () => {
    patchMock.mockResolvedValue({});
    getMock.mockResolvedValue({
      data: [
        {
          id: 7,
          name: 'Month end',
          reportType: 'revenue',
          format: 'csv',
          frequency: 'monthly',
          dayOfWeek: null,
          dayOfMonth: 31,
          reportPeriod: 'previousMonth',
          filters: null,
          recipientEmails: ['a@example.com'],
          isEnabled: true,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'reports.editSchedule' }));
    const dialog = within(screen.getByRole('dialog'));
    const save = (): void => {
      fireEvent.click(dialog.getByRole('button', { name: /common\.save/ }));
    };
    const day = dialog.getByLabelText('reports.dayOfMonth');
    for (const value of ['30', '0', '']) {
      fireEvent.change(day, { target: { value } });
      save();
      expect(patchMock).not.toHaveBeenCalled();
    }
    expect(dialog.getByText('validation.required')).toBeDefined();

    fireEvent.change(day, { target: { value: '31' } });
    fireEvent.change(dialog.getByLabelText('reports.name'), { target: { value: 'Renamed' } });
    save();
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/report-schedules/7', { name: 'Renamed' });
    });
  });

  it('a refused name shows at its field and goes when the name changes', async () => {
    patchMock.mockRejectedValue(
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        error: 'body/name Too big',
        details: { name: 'must NOT have more than 255 characters' },
      }),
    );
    getMock.mockResolvedValue({
      data: [
        {
          ...{ id: 7, name: 'A', reportType: 'revenue', format: 'csv', frequency: 'daily' },
          ...{ dayOfWeek: null, dayOfMonth: null, reportPeriod: 'previousDay', filters: null },
          ...{ recipientEmails: ['a@example.com'], isEnabled: true },
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'reports.editSchedule' }));
    const dialog = within(screen.getByRole('dialog'));
    const name = dialog.getByLabelText('reports.name');
    fireEvent.change(name, { target: { value: 'x'.repeat(256) } });
    fireEvent.click(dialog.getByRole('button', { name: /common\.save/ }));
    expect(await dialog.findByRole('alert')).toBeDefined();
    expect(name.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(name, { target: { value: 'B' } });
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(name.getAttribute('aria-invalid')).not.toBe('true');
  });

  it.each([
    ['hides the driver the viewer may not read', {}, false],
    ['offers the driver to who may read it', { driverId: 'drv_1' }, true],
  ])('says that a schedule is for one driver, and %s', async (_, filters, offered) => {
    patchMock.mockResolvedValue({});
    getMock.mockResolvedValue({
      data: [
        {
          id: 7,
          name: 'One driver',
          reportType: 'sessions',
          format: 'csv',
          frequency: 'daily',
          dayOfWeek: null,
          dayOfMonth: null,
          reportPeriod: 'previousDay',
          filters,
          filteredByDriver: true,
          recipientEmails: ['a@example.com'],
          isEnabled: true,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    renderTab();
    expect(await screen.findByText('reports.filteredByDriver')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'reports.editSchedule' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryAllByLabelText('reports.driver')).toHaveLength(offered ? 1 : 0);
    expect(dialog.queryAllByText('reports.filteredByDriverHint')).toHaveLength(offered ? 0 : 1);
    // A save sends no filters, so the stored driver stays.
    fireEvent.change(dialog.getByLabelText('reports.name'), { target: { value: 'Renamed' } });
    fireEvent.click(dialog.getByRole('button', { name: /common\.save/ }));
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/report-schedules/7', { name: 'Renamed' });
    });
  });

  it('says that the schedules did not load instead of showing nothing', async () => {
    getMock.mockRejectedValue(new Error('down'));
    renderTab();
    expect(await screen.findByRole('button', { name: 'common.retry' })).toBeDefined();
    expect(screen.queryByText('reports.noSchedules')).toBeNull();
  });
});
