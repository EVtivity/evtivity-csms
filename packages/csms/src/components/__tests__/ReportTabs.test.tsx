// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock, patchMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  patchMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

vi.mock('@/lib/api', () => ({
  api: { get: getMock, post: postMock, patch: patchMock, delete: vi.fn() },
}));

vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));

vi.mock('@/lib/config', () => ({ API_BASE_URL: 'https://api.example.com' }));

vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { GenerateTab } from '../reports/GenerateTab';
import { SchedulesTab } from '../reports/SchedulesTab';
import { GeneratedReportsTab } from '../reports/GeneratedReportsTab';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const ALL = ['csv', 'pdf', 'xlsx'];
const STATION = { schedulable: true, filters: ['siteId', 'stationId'] };
const REPORT_TYPES = [
  { type: 'revenue', formats: ALL, generateFromUi: true, ...STATION },
  { type: 'custom', formats: ['pdf'], generateFromUi: true, ...STATION },
  { type: 'nevi', formats: ['xlsx'], generateFromUi: false, ...STATION, filters: [] },
];
const INVOICE_FILTERS = ['periodBasis', 'status', 'recipientType', 'paymentMethod'];
/** The types a Finance Manager gets: the finance exports only. */
const FINANCE_TYPES = [
  {
    type: 'invoices',
    formats: ['csv', 'xlsx'],
    generateFromUi: true,
    schedulable: true,
    filters: INVOICE_FILTERS,
  },
  {
    type: 'invoicePdfs',
    formats: ['zip'],
    generateFromUi: true,
    schedulable: false,
    filters: INVOICE_FILTERS,
  },
];

function serveTypes(types: unknown[]): void {
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/reports/types') return Promise.resolve(types);
    return Promise.resolve({ data: [], total: 0 });
  });
}

getMock.mockImplementation((url: string) => {
  if (url === '/v1/reports/types') return Promise.resolve(REPORT_TYPES);
  return Promise.resolve({ data: [], total: 0 });
});

function renderTab(ui: React.JSX.Element): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

function options(select: HTMLElement): Array<{ value: string; label: string | null }> {
  return [...(select as HTMLSelectElement).options].map((o) => ({
    value: o.value,
    label: o.textContent,
  }));
}

async function selectWithOptions(id: string, count: number): Promise<HTMLSelectElement> {
  await waitFor(() => {
    const el = document.getElementById(id) as HTMLSelectElement | null;
    expect(el?.options.length).toBe(count);
  });
  return document.getElementById(id) as HTMLSelectElement;
}

afterEach(() => {
  cleanup();
  postMock.mockReset();
  patchMock.mockReset();
});

function dateInputs(): HTMLElement[] {
  return screen
    .queryAllByLabelText('common.startDate')
    .concat(screen.queryAllByLabelText('common.endDate'));
}

function submitForm(el: HTMLElement): void {
  const form = el.closest('form');
  if (form == null) throw new Error('form not found');
  fireEvent.submit(form);
}

const SCHEDULE = {
  id: 7,
  name: 'Monthly',
  reportType: 'revenue',
  format: 'csv',
  frequency: 'monthly',
  dayOfWeek: null,
  dayOfMonth: 1,
  recipientEmails: ['ops@example.com'],
  filters: { siteId: 'sit_1', dateFrom: '2026-01-01', dateTo: '2026-01-31' },
  reportPeriod: 'custom',
  isEnabled: true,
  createdAt: '2026-01-01T00:00:00Z',
};

describe('GenerateTab', () => {
  it('offers the types the server marks generateFromUi, labelled by locale key', async () => {
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    const typeSelect = await selectWithOptions('report-type', 2);
    expect(options(typeSelect)).toEqual([
      { value: 'revenue', label: 'reports.types.revenue' },
      { value: 'custom', label: 'reports.types.custom' },
    ]);
    expect(getMock).toHaveBeenCalledWith('/v1/reports/types');
  });

  it('offers the formats of the selected type and submits them', async () => {
    postMock.mockResolvedValue({ id: 'r1', status: 'pending' });
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    const typeSelect = await selectWithOptions('report-type', 2);
    const formatSelect = document.getElementById('report-format') as HTMLSelectElement;
    expect(options(formatSelect).map((o) => o.value)).toEqual(ALL);

    fireEvent.change(typeSelect, { target: { value: 'custom' } });
    expect(options(formatSelect)).toEqual([{ value: 'pdf', label: 'reports.formats.pdf' }]);

    fireEvent.change(document.getElementById('report-name') as HTMLInputElement, {
      target: { value: 'Custom' },
    });
    const form = typeSelect.closest('form');
    if (form == null) throw new Error('form not found');
    fireEvent.submit(form);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/reports/generate',
        expect.objectContaining({ reportType: 'custom', format: 'pdf' }),
      );
    });
  });
});

describe('SchedulesTab', () => {
  it('offers the generateFromUi types and their formats in the schedule form', async () => {
    renderTab(<SchedulesTab />);
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/reports/types');
    });
    fireEvent.click(screen.getByText('reports.createSchedule'));
    const typeSelect = await selectWithOptions('schedule-type', 2);
    expect(options(typeSelect)).toEqual([
      { value: 'revenue', label: 'reports.types.revenue' },
      { value: 'custom', label: 'reports.types.custom' },
    ]);
    fireEvent.change(typeSelect, { target: { value: 'custom' } });
    const formatSelect = document.getElementById('schedule-format') as HTMLSelectElement;
    expect(options(formatSelect).map((o) => o.value)).toEqual(['pdf']);
  });
});

describe('Site, Station and Driver filters', () => {
  const SESSIONS = {
    type: 'sessions',
    formats: ALL,
    generateFromUi: true,
    schedulable: true,
    filters: ['siteId', 'stationId', 'driverId'],
  };
  const pickers = (prefix: string): string[] =>
    ['site', 'station', 'driver'].filter((f) => document.getElementById(`${prefix}-${f}`) != null);

  afterEach(() => {
    useAuth.setState({ permissions: permissionCatalog.all() });
    serveTypes(REPORT_TYPES);
  });

  it('shows in both tabs only the filters the chosen type takes', async () => {
    serveTypes([SESSIONS, ...REPORT_TYPES, ...FINANCE_TYPES]);
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    renderTab(<SchedulesTab />);
    fireEvent.click(screen.getByText('reports.createSchedule'));
    for (const [prefix, count] of [
      ['report', 5],
      ['schedule', 4],
    ] as const) {
      const type = await selectWithOptions(`${prefix}-type`, count);
      expect(pickers(prefix)).toEqual(['site', 'station', 'driver']);
      fireEvent.change(type, { target: { value: 'revenue' } });
      expect(pickers(prefix)).toEqual(['site', 'station']);
      fireEvent.change(type, { target: { value: 'invoices' } });
      expect(pickers(prefix)).toEqual([]);
    }
  });

  it('hides the driver without drivers:read', async () => {
    useAuth.setState({
      permissions: permissionCatalog.all().filter((p) => !p.startsWith('drivers:')),
    });
    serveTypes([SESSIONS]);
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    await selectWithOptions('report-type', 1);
    expect(pickers('report')).toEqual(['site', 'station']);
  });

  it('loads the stored filters of a schedule and saves a cleared and a picked one', async () => {
    const stored = { siteId: 'sit_1', stationId: 'sta_1', dateFrom: '2026-01-01' };
    getMock.mockImplementation((url: string) => {
      if (url === '/v1/reports/types') return Promise.resolve([SESSIONS]);
      if (url === '/v1/report-schedules') {
        return Promise.resolve({
          data: [{ ...SCHEDULE, reportType: 'sessions', filters: stored }],
        });
      }
      if (url === '/v1/sites/sit_1') return Promise.resolve({ id: 'sit_1', name: 'Harbor' });
      if (url === '/v1/stations/sta_1') return Promise.resolve({ id: 'sta_1', stationId: 'CS-1' });
      if (url.startsWith('/v1/drivers')) {
        const ana = { id: 'drv_1', firstName: 'Ana', lastName: 'Lee', email: null };
        return Promise.resolve(url.includes('?') ? { data: [ana], total: 1 } : ana);
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    patchMock.mockResolvedValue({});
    renderTab(<SchedulesTab />);
    fireEvent.click(await screen.findByText('reports.editSchedule'));
    await waitFor(() => {
      expect((document.getElementById('schedule-site') as HTMLInputElement).value).toBe('Harbor');
      expect((document.getElementById('schedule-station') as HTMLInputElement).value).toBe('CS-1');
    });
    fireEvent.focus(screen.getByLabelText('reports.driver'));
    fireEvent.click(await screen.findByRole('option', { name: /Ana Lee/ }));
    // Clearing the station keeps the site.
    fireEvent.click(screen.getAllByLabelText('common.clear')[1] as HTMLElement);
    submitForm(document.getElementById('schedule-name') as HTMLElement);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/v1/report-schedules/7',
        expect.objectContaining({
          filters: { siteId: 'sit_1', driverId: 'drv_1', dateFrom: '2026-01-01' },
        }),
      );
    });
  });
});

describe('Finance report types', () => {
  afterEach(() => {
    serveTypes(REPORT_TYPES);
  });

  it('shows the finance filters instead of the site and station and sends only what the type takes', async () => {
    serveTypes(FINANCE_TYPES);
    postMock.mockResolvedValue({ id: 'r1', status: 'pending' });
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    await selectWithOptions('report-type', 2);
    expect(document.getElementById('report-site')).toBeNull();
    expect(document.getElementById('report-station')).toBeNull();
    const basis = document.getElementById('generate-periodBasis') as HTMLSelectElement;
    expect(options(basis).map((o) => o.value)).toEqual(['issued', 'billing']);
    const method = document.getElementById('generate-paymentMethod') as HTMLSelectElement;
    expect(options(method).map((o) => o.value)).toEqual([
      '',
      'bank_transfer',
      'cash',
      'direct_debit',
      'card_external',
      'provider',
      'other',
    ]);
    expect(document.getElementById('generate-groupBy')).toBeNull();
    fireEvent.change(basis, { target: { value: 'billing' } });
    fireEvent.change(document.getElementById('generate-recipientType') as HTMLSelectElement, {
      target: { value: 'fleet' },
    });
    fireEvent.change(document.getElementById('report-name') as HTMLInputElement, {
      target: { value: 'Fleet invoices' },
    });
    submitForm(basis);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/reports/generate',
        expect.objectContaining({
          reportType: 'invoices',
          format: 'csv',
          filters: { periodBasis: 'billing', recipientType: 'fleet' },
        }),
      );
    });
  });

  it('names the 2000 invoice bound of the PDF ZIP', async () => {
    serveTypes(FINANCE_TYPES);
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    const typeSelect = await selectWithOptions('report-type', 2);
    expect(screen.queryByText('reports.finance.invoicePdfsHelper')).toBeNull();
    fireEvent.change(typeSelect, { target: { value: 'invoicePdfs' } });
    expect(screen.getByText('reports.finance.invoicePdfsHelper')).toBeTruthy();
    const formatSelect = document.getElementById('report-format') as HTMLSelectElement;
    expect(options(formatSelect).map((o) => o.value)).toEqual(['zip']);
  });

  it('never offers the PDF ZIP for a schedule', async () => {
    serveTypes(FINANCE_TYPES);
    renderTab(<SchedulesTab />);
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/reports/types');
    });
    fireEvent.click(screen.getByText('reports.createSchedule'));
    const typeSelect = await selectWithOptions('schedule-type', 1);
    expect(options(typeSelect).map((o) => o.value)).toEqual(['invoices']);
    expect(document.getElementById('schedule-status')).toBeTruthy();
  });
});

describe('Report period', () => {
  it('Generate tab hides the dates for a relative period and sends the period with the filters', async () => {
    postMock.mockResolvedValue({ id: 'r1', status: 'pending' });
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    await selectWithOptions('report-type', 2);
    const period = document.getElementById('generate-period') as HTMLSelectElement;
    expect(period.options).toHaveLength(11);
    expect(period.value).toBe('custom');
    expect(dateInputs().length).toBeGreaterThan(0);
    fireEvent.change(period, { target: { value: 'last7Days' } });
    expect(dateInputs()).toHaveLength(0);
    fireEvent.change(document.getElementById('report-name') as HTMLInputElement, {
      target: { value: 'Week' },
    });
    submitForm(period);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/reports/generate',
        expect.objectContaining({ reportPeriod: 'last7Days', filters: {} }),
      );
    });
  });

  it('refuses an end date before the start date and says so', async () => {
    renderTab(<GenerateTab onGenerated={vi.fn()} />);
    await selectWithOptions('report-type', 2);
    const name = document.getElementById('report-name') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'November' } });
    const [from, to] = dateInputs();
    fireEvent.change(from as HTMLElement, { target: { value: '2026-11-30' } });
    fireEvent.change(to as HTMLElement, { target: { value: '2026-11-01' } });
    submitForm(name);
    expect(await screen.findByText('reports.dateRangeReversed')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('a new schedule covers the last whole day, week or month, and a picked period stays', async () => {
    renderTab(<SchedulesTab />);
    fireEvent.click(screen.getByText('reports.createSchedule'));
    await selectWithOptions('schedule-type', 2);
    const period = document.getElementById('schedule-period') as HTMLSelectElement;
    const frequency = document.getElementById('schedule-frequency') as HTMLSelectElement;
    expect(period.value).toBe('previousDay');
    fireEvent.change(frequency, { target: { value: 'weekly' } });
    expect(period.value).toBe('previousWeek');
    fireEvent.change(frequency, { target: { value: 'monthly' } });
    expect(period.value).toBe('previousMonth');
    fireEvent.change(period, { target: { value: 'last7Days' } });
    fireEvent.change(frequency, { target: { value: 'daily' } });
    expect(period.value).toBe('last7Days');
  });

  it('Schedules tab offers Custom with its dates and sends none for Previous Month', async () => {
    postMock.mockResolvedValue({ id: 1 });
    renderTab(<SchedulesTab />);
    fireEvent.click(screen.getByText('reports.createSchedule'));
    await selectWithOptions('schedule-type', 2);
    const period = document.getElementById('schedule-period') as HTMLSelectElement;
    expect(period.options).toHaveLength(11);
    fireEvent.change(period, { target: { value: 'custom' } });
    // Fixed dates cover the same days on every run, and the form says so.
    expect(screen.getByText('reports.fixedDatesNote')).toBeTruthy();
    expect(dateInputs().length).toBeGreaterThan(0);
    fireEvent.change(period, { target: { value: 'previousMonth' } });
    expect(dateInputs()).toHaveLength(0);
    fireEvent.change(document.getElementById('schedule-name') as HTMLInputElement, {
      target: { value: 'Monthly' },
    });
    fireEvent.change(document.getElementById('schedule-emails') as HTMLInputElement, {
      target: { value: 'ops@example.com' },
    });
    submitForm(period);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/report-schedules',
        expect.objectContaining({ reportPeriod: 'previousMonth', filters: {} }),
      );
    });
  });

  it('shows the period on the card and switches an edited custom schedule to Last 7 Days', async () => {
    getMock.mockImplementation((url: string) => {
      if (url === '/v1/reports/types') return Promise.resolve(REPORT_TYPES);
      if (url === '/v1/report-schedules') return Promise.resolve({ data: [SCHEDULE] });
      return Promise.resolve({ data: [], total: 0 });
    });
    patchMock.mockResolvedValue({});
    try {
      renderTab(<SchedulesTab />);
      await screen.findByText('Monthly');
      expect(screen.getByText('reports.periods.custom')).toBeTruthy();
      fireEvent.click(screen.getByText('reports.editSchedule'));
      const period = document.getElementById('schedule-period') as HTMLSelectElement;
      expect(period.value).toBe('custom');
      expect(dateInputs().length).toBeGreaterThan(0);
      fireEvent.change(period, { target: { value: 'last7Days' } });
      submitForm(period);
      await waitFor(() => {
        expect(patchMock).toHaveBeenCalledWith(
          '/v1/report-schedules/7',
          expect.objectContaining({ reportPeriod: 'last7Days', filters: { siteId: 'sit_1' } }),
        );
      });
    } finally {
      getMock.mockImplementation((url: string) => {
        if (url === '/v1/reports/types') return Promise.resolve(REPORT_TYPES);
        return Promise.resolve({ data: [], total: 0 });
      });
    }
  });
});

describe('GeneratedReportsTab', () => {
  it('filters by every report type, including the ones the Generate tab does not offer', async () => {
    renderTab(<GeneratedReportsTab />);
    await waitFor(() => {
      expect(
        screen.getAllByLabelText('common.filterByReportType')[0]?.querySelectorAll('option'),
      ).toHaveLength(4);
    });
    const filter = screen.getAllByLabelText('common.filterByReportType')[0] as HTMLElement;
    expect(options(filter)).toEqual([
      { value: '', label: 'common.all' },
      { value: 'revenue', label: 'reports.types.revenue' },
      { value: 'custom', label: 'reports.types.custom' },
      { value: 'nevi', label: 'reports.types.nevi' },
    ]);
  });

  it('sorts the list on the server when a sortable header is clicked', async () => {
    getMock.mockImplementation((url: string) => {
      if (url === '/v1/reports/types') return Promise.resolve(REPORT_TYPES);
      return Promise.resolve({
        data: [
          {
            id: 'rep_1',
            name: 'Q1',
            reportType: 'revenue',
            status: 'completed',
            format: 'csv',
            fileName: null,
            fileSize: 10,
            error: null,
            createdAt: '2026-01-01T00:00:00.000Z',
            completedAt: null,
          },
        ],
        total: 1,
      });
    });
    renderTab(<GeneratedReportsTab />);
    fireEvent.click(await screen.findByTestId('sort-fileSize'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(expect.stringContaining('sort=fileSize&order=asc'));
    });
  });
});
