// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { postMock, getMock, canWrite, rows, paginatedQuery } = vi.hoisted(() => ({
  postMock: vi.fn(),
  getMock: vi.fn<(path: string) => Promise<unknown>>(() => Promise.resolve([])),
  paginatedQuery: vi.fn(),
  canWrite: { value: true },
  rows: { value: [] as Array<Record<string, unknown>> },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock, patch: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => canWrite.value };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  formatDateTime: (v: string) => v,
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/hooks/use-paginated-query', () => ({
  usePaginatedQuery: (...args: unknown[]) => {
    paginatedQuery(...args);
    return {
      data: rows.value,
      isLoading: false,
      page: 1,
      totalPages: 1,
      setPage: vi.fn(),
    };
  },
}));

import { ApiError } from '@/lib/api';
import { RoamingCdrs } from '../RoamingCdrs';

function cdr(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 1,
    partnerId: 'opr_1',
    ocpiCdrId: 'CDR-1',
    chargingSessionId: 'ses_1',
    totalEnergy: '10',
    totalCost: '4',
    currency: 'EUR',
    isCredit: false,
    hasCredit: false,
    supersededAt: null,
    pushStatus: 'sent',
    waitReason: null,
    pushError: null,
    createdAt: '2026-10-01T00:00:00Z',
    partnerName: 'Peer',
    ...over,
  };
}

function renderPage(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <RoamingCdrs />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  getMock.mockImplementation(() => Promise.resolve([]));
  cleanup();
  vi.clearAllMocks();
  canWrite.value = true;
  rows.value = [];
});

describe('sessions without a final cost', () => {
  it('are named with a link, since their partner got no CDR', async () => {
    getMock.mockImplementation((path) =>
      Promise.resolve(
        path === '/v1/ocpi/cdrs/missing-costs'
          ? {
              total: 1,
              sessions: [
                {
                  chargingSessionId: 'ses_9',
                  partnerName: 'Peer',
                  endedAt: '2026-12-01T00:00:00Z',
                },
              ],
            }
          : [],
      ),
    );
    renderPage();
    const note = await screen.findByTestId('missing-costs');
    expect(note.textContent).toContain('roaming.cdrs.missingCostLine');
    expect(screen.getByRole('link', { name: 'ses_9' }).getAttribute('href')).toBe(
      '/sessions/ses_9',
    );
  });
});

describe('the notes above the list', () => {
  const session = { chargingSessionId: 'ses_9', partnerName: 'Peer', endedAt: null };

  it.each([
    [1, false],
    [4, true],
  ])('say how many more sessions have no final cost (%i in all)', async (total, more) => {
    getMock.mockImplementation((path) =>
      Promise.resolve(path === '/v1/ocpi/cdrs/missing-costs' ? { total, sessions: [session] } : []),
    );
    renderPage();
    const note = await screen.findByTestId('missing-costs');
    expect(note.textContent.includes('roaming.cdrs.missingCostMore')).toBe(more);
  });

  it('show a failed read with Retry', async () => {
    getMock.mockRejectedValue(new Error('down'));
    renderPage();
    const failed = await screen.findByTestId('missing-costs-error');
    expect(await screen.findByTestId('held-credits-error')).toBeTruthy();
    getMock.mockResolvedValue([]);
    fireEvent.click(within(failed).getByRole('button', { name: 'common.retry' }));
    await waitFor(() => {
      expect(screen.queryByTestId('missing-costs-error')).toBeNull();
    });
  });
});

describe('Roaming CDRs actions', () => {
  it('keeps the dialog open with the reason of a refusal and what was typed', async () => {
    postMock.mockRejectedValue(new ApiError(409, { code: 'X', error: 'Already credited' }));
    rows.value = [cdr({ ocpiCdrId: 'CDR-9' })];
    renderPage();
    fireEvent.click(screen.getByText('roaming.cdrs.creditAction'));
    fireEvent.change(screen.getByLabelText('roaming.cdrs.reason'), {
      target: { value: '  Wrong tariff ' },
    });
    const confirm = screen.getAllByText('roaming.cdrs.creditAction').at(-1);
    if (confirm == null) throw new Error('no confirm button');
    fireEvent.click(confirm);
    expect(await screen.findByText('Already credited')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith('/v1/ocpi/cdrs/credit', {
      originalCdrId: 'CDR-9',
      reason: 'Wrong tariff',
    });
    expect(screen.getByLabelText<HTMLTextAreaElement>('roaming.cdrs.reason').value).toBe(
      '  Wrong tariff ',
    );
  });

  it('offers credit, then reissue after a credit, and a push retry for a failed CDR', () => {
    rows.value = [
      cdr({ id: 1, ocpiCdrId: 'CDR-1' }),
      cdr({ id: 2, ocpiCdrId: 'CDR-2', hasCredit: true, pushStatus: 'failed' }),
      // A received CDR (no session) and a superseded one offer nothing.
      cdr({ id: 3, ocpiCdrId: 'CDR-3', chargingSessionId: null }),
      cdr({ id: 4, ocpiCdrId: 'CDR-4', hasCredit: true, supersededAt: '2026-10-02T00:00:00Z' }),
    ];
    renderPage();

    expect(screen.getAllByText('roaming.cdrs.creditAction')).toHaveLength(1);
    expect(screen.getAllByText('roaming.cdrs.reissueAction')).toHaveLength(1);
    expect(screen.getAllByText('roaming.cdrs.pushAction')).toHaveLength(1);
    expect(screen.getByText('roaming.cdrs.superseded')).toBeDefined();
  });

  it('reissues with the reason the operator gives', async () => {
    postMock.mockResolvedValue({ status: 'reissued' });
    rows.value = [cdr({ ocpiCdrId: 'CDR-9', hasCredit: true })];
    renderPage();

    fireEvent.click(screen.getByText('roaming.cdrs.reissueAction'));
    fireEvent.change(screen.getByLabelText('roaming.cdrs.reason'), {
      target: { value: 'Corrected tariff' },
    });
    const confirm = screen.getAllByText('roaming.cdrs.reissueAction').at(-1);
    if (confirm == null) throw new Error('no confirm button');
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/ocpi/cdrs/CDR-9/reissue', {
        reason: 'Corrected tariff',
      });
    });
  });

  it('says why a CDR waits or failed, and settles a credit outside with a reason', async () => {
    postMock.mockResolvedValue({ pushStatus: 'settled_outside' });
    rows.value = [
      cdr({
        id: 1,
        ocpiCdrId: 'CR-1',
        isCredit: true,
        pushStatus: 'failed',
        pushError: 'Partner rejected CDR: 2001 No credits',
      }),
      cdr({ id: 2, ocpiCdrId: 'CDR-2', pushStatus: 'pending', waitReason: 'waiting_for_credit' }),
    ];
    renderPage();
    expect(screen.getByText('Partner rejected CDR: 2001 No credits')).toBeDefined();
    expect(screen.getByText('roaming.cdrs.waiting_for_credit')).toBeDefined();

    fireEvent.click(screen.getByText('roaming.cdrs.settleAction'));
    fireEvent.change(screen.getByLabelText('roaming.cdrs.reason'), {
      target: { value: 'Bank transfer' },
    });
    fireEvent.click(screen.getAllByText('roaming.cdrs.settleAction').at(-1) as HTMLElement);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/ocpi/cdrs/CR-1/settle', {
        reason: 'Bank transfer',
      });
    });
  });

  it('counts the held credits of a partner and sends all of them', async () => {
    getMock.mockImplementation((path) =>
      Promise.resolve(
        path === '/v1/ocpi/cdrs/held-credits'
          ? [{ partnerId: 'opr_1', partnerName: 'Peer', count: 3 }]
          : null,
      ),
    );
    postMock.mockResolvedValue({ count: 3 });
    rows.value = [
      cdr({ ocpiCdrId: 'CR-2', isCredit: true, pushStatus: 'pending', waitReason: 'held' }),
    ];
    renderPage();
    expect(await screen.findByText('roaming.cdrs.heldLine')).toBeDefined();
    expect(screen.getByText('roaming.cdrs.sendAction')).toBeDefined();
    fireEvent.click(screen.getByText('roaming.cdrs.sendAllAction'));
    fireEvent.click(screen.getAllByText('roaming.cdrs.sendAllAction').at(-1) as HTMLElement);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/ocpi/cdrs/held-credits', {
        partnerId: 'opr_1',
        action: 'send',
      });
    });
  });

  it('shows no actions without roaming:write', () => {
    canWrite.value = false;
    rows.value = [cdr({ pushStatus: 'failed' })];
    renderPage();

    expect(screen.queryByText('common.actions')).toBeNull();
    expect(screen.queryByText('roaming.cdrs.pushAction')).toBeNull();
  });

  it('requests the list sorted by a column when its header is clicked', async () => {
    rows.value = [cdr({})];
    renderPage();

    fireEvent.click(screen.getByTestId('sort-totalCost'));

    await waitFor(() => {
      expect(paginatedQuery).toHaveBeenLastCalledWith('ocpi-cdrs', '/v1/ocpi/cdrs', {
        sort: 'totalCost',
        order: 'asc',
      });
    });
  });
});
