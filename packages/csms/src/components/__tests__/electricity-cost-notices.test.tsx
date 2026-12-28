// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { postMock, getMock, toastMock, permission } = vi.hoisted(() => ({
  postMock: vi.fn(),
  getMock: vi.fn(),
  toastMock: vi.fn(),
  permission: { canWrite: true },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null
        ? key
        : `${key}(${Object.entries(opts)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(',')})`,
  }),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { post: postMock, get: getMock } };
});
vi.mock('@/lib/auth', () => ({
  useHasPermission: () => permission.canWrite,
  useAuth: (select: (s: { permissions: string[]; timezone: string }) => unknown) =>
    select({
      timezone: 'UTC',
      permissions: permission.canWrite ? ['sites:write'] : [],
    }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import {
  RecalculateElectricityCostAction,
  SiteElectricityRatesNotice,
} from '../ElectricityCostNotices';
import { RecalculateButton } from '../recalculate-button';

function wrap(node: React.ReactNode): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

afterEach(() => {
  cleanup();
  postMock.mockReset();
  getMock.mockReset();
  toastMock.mockReset();
  permission.canWrite = true;
});

describe('RecalculateElectricityCostAction', () => {
  it('confirms, repeats the request while costs remain, toasts the total and refreshes', async () => {
    postMock
      .mockResolvedValueOnce({ updated: 900, remaining: 103, next: 'ses_1' })
      .mockResolvedValueOnce({ updated: 0, remaining: 103, next: 'ses_2' })
      .mockResolvedValueOnce({ updated: 102, remaining: 1, next: null });
    const queryClient = wrap(
      <RecalculateElectricityCostAction siteId="sit_rates" siteName="Residential Complex" />,
    );
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostRecalculate' }));
    expect(
      screen.getByText('sites.electricityCostRecalculateConfirm(site=Residential Complex)'),
    ).toBeTruthy();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'sites.electricityCostRecalculate' }),
    );

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'sites.electricityCostRecalculated(count=1002)',
        description: 'sites.electricityCostRecalculateRemaining(count=1)',
        variant: 'success',
      });
    });
    expect(postMock).toHaveBeenCalledTimes(3);
    expect(postMock).toHaveBeenCalledWith('/v1/sites/sit_rates/electricity-cost/recalculate', {});
    // Without the second choice no stored cost is even looked at.
    expect(postMock.mock.calls.some(([url]) => String(url).includes('replace'))).toBe(false);
    expect(getMock).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sessions'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sites', 'sit_rates'] });
  });

  it('replaces stored costs only after the second choice, with its days and the number', async () => {
    getMock.mockResolvedValue({ sessions: 12 });
    postMock.mockImplementation((url: string, body: { after?: string }) =>
      Promise.resolve(
        !url.endsWith('/replace')
          ? { updated: 0, remaining: 0, next: null }
          : body.after == null
            ? { replaced: 7, kept: 0, next: 'ses_7' }
            : { replaced: 2, kept: 1, next: null },
      ),
    );
    wrap(<RecalculateElectricityCostAction siteId="sit_1" siteName="Depot" />);
    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostRecalculate' }));
    const box = screen.getByRole<HTMLInputElement>('checkbox');
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await screen.findByText('sites.electricityCostReplaceQuestion(count=12)');
    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostReplaceConfirm' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'sites.electricityCostReplacedTitle',
        description: 'sites.electricityCostReplaced(replaced=9,kept=1)',
        variant: 'success',
      });
    });
    const day = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string;
    expect(postMock).toHaveBeenLastCalledWith('/v1/sites/sit_1/electricity-cost/replace', {
      from: day,
      to: day,
      after: 'ses_7',
    });
  });

  it('cannot replace while the number is not known, and says so', async () => {
    getMock.mockRejectedValueOnce(new ApiError(0, { code: 'OFFLINE' }));
    wrap(<RecalculateElectricityCostAction siteId="sit_1" siteName="Depot" />);
    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostRecalculate' }));
    const confirm = (name: string): HTMLButtonElement =>
      within(screen.getByRole('dialog')).getByRole<HTMLButtonElement>('button', { name });
    // Filling missing costs needs no number.
    expect(confirm('sites.electricityCostRecalculate').disabled).toBe(false);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('status').textContent).toBe('sites.electricityCostCounting');
    expect(confirm('sites.electricityCostReplaceConfirm').disabled).toBe(true);
    const error = await screen.findByRole('alert');
    expect(error.textContent).toContain('sites.electricityCostCountUnknown');
    expect(confirm('sites.electricityCostReplaceConfirm').disabled).toBe(true);
    fireEvent.click(confirm('sites.electricityCostReplaceConfirm'));
    expect(postMock).not.toHaveBeenCalled();

    getMock.mockResolvedValue({ sessions: 12 });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('checkbox'));
    await screen.findByText('sites.electricityCostReplaceQuestion(count=12)');
    expect(confirm('sites.electricityCostReplaceConfirm').disabled).toBe(false);
  });

  it('sends nothing until confirmed and says when no session got a cost', async () => {
    postMock.mockResolvedValueOnce({ updated: 0, remaining: 0, next: null });
    wrap(<RecalculateElectricityCostAction siteId="sit_rates" siteName="Residential Complex" />);
    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostRecalculate' }));
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'sites.electricityCostRecalculate',
      }),
    );
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'sites.electricityCostRecalculateNone',
        variant: 'default',
      });
    });
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('starts on the current month of the site', () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T20:00:00Z'), toFake: ['Date'] });
    try {
      wrap(
        <RecalculateElectricityCostAction
          siteId="sit_1"
          siteName="Depot"
          timezone="Pacific/Auckland"
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostRecalculate' }));
      fireEvent.click(screen.getByRole('checkbox'));
      expect(screen.getByLabelText<HTMLInputElement>('common.from').value).toBe('2026-12-01');
      expect(screen.getByLabelText<HTMLInputElement>('common.to').value).toBe('2026-12-01');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says that the stored costs were kept when a replacement changed none', async () => {
    getMock.mockResolvedValue({ sessions: 3 });
    postMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/replace')
          ? { replaced: 0, kept: 3, next: null }
          : { updated: 0, remaining: 0, next: null },
      ),
    );
    wrap(<RecalculateElectricityCostAction siteId="sit_1" siteName="Depot" />);
    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostRecalculate' }));
    fireEvent.click(screen.getByRole('checkbox'));
    await screen.findByText('sites.electricityCostReplaceQuestion(count=3)');
    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostReplaceConfirm' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'sites.electricityCostKeptTitle' }),
      );
    });
  });

  it('refreshes the page after an error too, earlier requests stored their part', async () => {
    postMock
      .mockResolvedValueOnce({ updated: 900, remaining: 3, next: 'ses_1' })
      .mockRejectedValueOnce(new ApiError(0, { code: 'OFFLINE' }));
    const queryClient = wrap(<RecalculateElectricityCostAction siteId="sit_1" siteName="Depot" />);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: 'sites.electricityCostRecalculate' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'sites.electricityCostRecalculate',
      }),
    );
    await waitFor(() => {
      // The text of the code, never the message of the error object.
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });
    expect(JSON.stringify(toastMock.mock.calls)).not.toContain('API error');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sites', 'sit_1'] });
  });

  it('is hidden without sites:write', () => {
    permission.canWrite = false;
    wrap(<RecalculateElectricityCostAction siteId="sit_rates" siteName="Residential Complex" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('SiteElectricityRatesNotice', () => {
  it('reads one row of the rates for their totals', async () => {
    getMock.mockResolvedValue({ data: [], total: 0, hasDefault: false });
    wrap(<SiteElectricityRatesNotice siteId="sit_1" onOpenRates={vi.fn()} />);
    expect(await screen.findByText('sites.electricityRatesMissing')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_1/electricity-rates?page=1&limit=1');
  });

  it('warns when no period of any page is the default', async () => {
    getMock.mockResolvedValue({
      data: [{ id: 1, isDefault: false }],
      total: 12,
      hasDefault: false,
    });
    wrap(<SiteElectricityRatesNotice siteId="sit_1" onOpenRates={vi.fn()} />);
    expect(await screen.findByText('sites.electricityRatesNoDefault')).toBeTruthy();
  });

  it('shows nothing when a period on another page is the default', async () => {
    getMock.mockResolvedValue({ data: [{ id: 1, isDefault: false }], total: 12, hasDefault: true });
    wrap(<SiteElectricityRatesNotice siteId="sit_1" onOpenRates={vi.fn()} />);
    await waitFor(() => {
      expect(getMock).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('electricity-rates-notice')).toBeNull();
  });
});

describe('RecalculateButton', () => {
  it('is the shared outline Button with its icon and label', () => {
    const onClick = vi.fn();
    render(<RecalculateButton access="local" label="Recalculate" onClick={onClick} size="sm" />);
    const button = screen.getByRole('button', { name: 'Recalculate' });
    expect(button.querySelector('svg')).not.toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
