// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the devices browser test found hidden: the stations that refused a
// Free Vend switch, the answer of a station to its certificate, and the money
// added to a prepaid RFID card.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock } = vi.hoisted(() => {
  // The column visibility reads the screen width.
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  return { getMock: vi.fn(), postMock: vi.fn() };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key} ${JSON.stringify(values)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: getMock, post: postMock, patch: vi.fn(), delete: vi.fn(), put: vi.fn() },
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      public body: unknown,
    ) {
      super();
    }
  },
  getApiErrorCode: (err: unknown): string | null =>
    (err as { body?: { code?: string } } | null)?.body?.code ?? null,
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasAllSiteAccess: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { Tabs } from '@/components/ui/tabs';
import { FreeVendPushResult } from '../site/FreeVendPushResult';
import { CsrRequests, CsrRequestsTab } from '../certificates/CsrRequestsTab';
import { StationCertificatesTab } from '../certificates/StationCertificatesTab';
import { ApiError } from '@/lib/api';
import { UnusableCardConfirm, unusableCardOf } from '../payments/UnusableCardConfirm';
import { AddPrepaidMoneyDialog } from '../token/AddPrepaidMoneyDialog';

function wrap(node: React.ReactNode): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
});
afterEach(cleanup);

describe('FreeVendPushResult', () => {
  it('names the stations that refused, over both OCPP versions', async () => {
    getMock.mockImplementation((url: string) => {
      const push = url.includes('tpl_21') || url.includes('push_21') ? '21' : '16';
      if (url.includes('/pushes?')) {
        const counts =
          push === '21'
            ? { stationCount: 4, acceptedCount: 0, rejectedCount: 4 }
            : { stationCount: 1, acceptedCount: 1, rejectedCount: 0 };
        return Promise.resolve({
          data: [
            {
              id: `push_${push}`,
              ...counts,
              failedCount: 0,
              pendingCount: 0,
              createdAt: '2026-12-24T10:00:00Z',
            },
          ],
        });
      }
      return Promise.resolve({
        stations: [
          push === '21'
            ? {
                id: 1,
                stationId: 'sta_1',
                stationName: 'DP-21',
                status: 'rejected',
                errorInfo: 'UnknownVariable',
              }
            : {
                id: 2,
                stationId: 'sta_2',
                stationName: 'DP-16',
                status: 'accepted',
                errorInfo: null,
              },
        ],
      });
    });
    wrap(
      <FreeVendPushResult
        enabled
        templates={[
          { id: 'tpl_21', version: '2.x' },
          { id: 'tpl_16', version: '1.6' },
          { id: null, version: '1.6' },
        ]}
      />,
    );
    const result = await screen.findByTestId('free-vend-push-result');
    expect(result.textContent).toContain('sites.freeVendRefusedOn {"refused":4,"count":5}');
    expect(within(result).getByText('DP-21').closest('a')?.getAttribute('href')).toBe(
      '/stations/sta_1',
    );
    // The answer of the station in words.
    expect(result.textContent).toContain('states.unknown_variable');
    expect(result.textContent).not.toContain('DP-16');
    // One link per OCPP version, each says which stations it opens.
    expect(
      ['2.x', '1.6'].map((version) =>
        within(result)
          .getByText(`sites.freeVendShowPushVersion ${JSON.stringify({ version })}`)
          .closest('a')
          ?.getAttribute('href'),
      ),
    ).toEqual(['/station-configuration-pushes/push_21', '/station-configuration-pushes/push_16']);
  });

  it('shows nothing before the first switch', async () => {
    getMock.mockResolvedValue({ data: [] });
    wrap(<FreeVendPushResult enabled={false} templates={[{ id: 'tpl_1', version: '1.6' }]} />);
    await waitFor(() => {
      expect(getMock).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('free-vend-push-result')).toBeNull();
  });
});

describe('CsrRequestsTab', () => {
  const csr = (id: number, fields: Record<string, unknown>) => ({
    id,
    stationId: 'sta_1',
    stationOcppId: 'DP-21',
    subject: 'CN=DP-21',
    csr: `REQUEST-${String(id)}`,
    certificateType: 'ChargingStationCertificate',
    status: 'signed',
    stationStatus: null,
    stationStatusReason: null,
    providerReference: null,
    errorMessage: null,
    submittedAt: null,
    completedAt: null,
    createdAt: '2026-12-24T10:00:00Z',
    ...fields,
  });

  it('names the station, shows its answer, and signs again until it is installed', async () => {
    getMock.mockResolvedValue({
      data: [
        csr(1, { status: 'pending' }),
        csr(2, { stationStatus: 'sent' }),
        csr(3, { stationStatus: 'refused', stationStatusReason: 'InvalidCertificate' }),
        csr(4, { stationStatus: 'installed' }),
      ],
      total: 4,
    });
    wrap(
      <Tabs value="csr" onValueChange={() => undefined}>
        <CsrRequestsTab />
      </Tabs>,
    );
    const rows = (await screen.findAllByText('DP-21')).map((cell) => cell.closest('tr'));
    expect(rows).toHaveLength(4);
    expect(rows[1]?.textContent).toContain('pnc.sentHint');
    expect(rows[2]?.textContent).toContain('pnc.refusedByStation {"reason":"InvalidCertificate"}');
    expect(rows[3]?.textContent).toContain('pnc.installed');
    // The state follows the station, Source is in the column menu (1440 pixels).
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent.trim())).toEqual([
      'pnc.station',
      expect.stringContaining('common.status'),
      'pnc.subject',
      expect.stringContaining('pnc.certificateType'),
      expect.stringContaining('common.created'),
      '',
    ]);
    const signButtons = rows.map((row) =>
      within(row as HTMLElement)
        .queryAllByRole('button', { name: /^pnc\.sign/ })
        .map((button) => button.textContent),
    );
    expect(signButtons).toEqual([['pnc.sign'], ['pnc.signAgain'], ['pnc.signAgain'], []]);
    fireEvent.click(within(rows[0] as HTMLElement).getByLabelText('pnc.viewRequest'));
    expect(screen.getByDisplayValue('REQUEST-1')).toBeTruthy();
    expect(screen.getByText('pnc.downloadRequest')).toBeTruthy();
  });

  it('says in the dialog what is wrong with a certificate signed by hand', async () => {
    getMock.mockResolvedValue({ data: [csr(1, { status: 'pending' })], total: 1 });
    wrap(<CsrRequests chargersOnly />);
    fireEvent.click(await screen.findByRole('button', { name: 'pnc.sign' }));
    expect(getMock.mock.calls[0]?.[0]).toMatch(
      /status=pending&certificateType=ChargingStationCertificate/,
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'SIGNED' } });
    postMock.mockRejectedValueOnce(
      new ApiError(400, { code: 'CERTIFICATE_NOT_ALLOWED', problem: 'other_name' }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'pnc.sign' }));
    await within(dialog).findByText('chargerCertificates.handSign.other_name');
    postMock.mockResolvedValue({ success: true });
    fireEvent.click(within(dialog).getByRole('button', { name: 'pnc.sign' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(postMock).toHaveBeenLastCalledWith('/v1/pnc/csr-requests/1/sign', {
      signedCertificateChain: 'SIGNED',
    });
  });
});

describe('StationCertificatesTab', () => {
  it('shows the state after the station and names a refusal of the station as one', async () => {
    const cert = (id: number, fields: Record<string, unknown>) => ({
      id,
      stationId: 'sta_1',
      stationOcppId: 'DP-21',
      confirmedAt: '2026-12-24T10:00:00Z',
      refusedByStation: false,
      certificateType: 'ChargingStationCertificate',
      serialNumber: `S-${String(id)}`,
      issuer: 'CN=CA',
      subject: 'CN=DP-21',
      validFrom: '2026-12-24T10:00:00Z',
      validTo: '2099-12-24T10:00:00Z',
      status: 'active',
      source: 'pki_provider',
      createdAt: '2026-12-24T10:00:00Z',
      ...fields,
    });
    getMock.mockResolvedValue({
      data: [
        cert(1, { status: 'revoked', refusedByStation: true, confirmedAt: null }),
        cert(2, { status: 'revoked' }),
        cert(3, { confirmedAt: null }),
        cert(4, { status: 'revoked', revokedReason: 'not_listed' }),
      ],
      total: 4,
    });
    wrap(
      <Tabs value="station" onValueChange={() => undefined}>
        <StationCertificatesTab />
      </Tabs>,
    );
    const rows = (await screen.findAllByText('DP-21')).map((cell) => cell.closest('tr'));
    expect(rows.map((row) => row?.cells[1]?.textContent)).toEqual([
      expect.stringMatching(/^pnc\.refused /),
      expect.stringMatching(/^pnc\.revoked /),
      expect.stringMatching(/^pnc\.active .*pnc\.waitingForAnswer$/),
      expect.stringMatching(/^pnc\.lost /),
    ]);
    expect(screen.queryByText('pnc.source')).toBeNull();
    expect(screen.queryByText('pnc.validFrom')).toBeNull();
    expect(screen.getByText('pnc.validTo')).toBeTruthy();
  });
});

describe('AddPrepaidMoneyDialog', () => {
  it('names the largest amount at the field and sends nothing above it', () => {
    wrap(
      <AddPrepaidMoneyDialog
        tokenId="tok_1"
        balanceCents={500}
        currency="USD"
        onOpenChange={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '1000000.01' } });
    fireEvent.click(screen.getByRole('button', { name: 'tokens.addMoney' }));
    expect(screen.getByText(/^validation\.max .*1,000,000\.00/)).toBeTruthy();
    expect(screen.getByRole('textbox').getAttribute('aria-invalid')).toBe('true');
    expect(postMock).not.toHaveBeenCalled();
  });

  it('says that nothing was added when the RFID card stopped being prepaid', async () => {
    postMock.mockRejectedValue(
      new ApiError(409, { error: 'Not prepaid', code: 'TOKEN_NOT_PREPAID' }),
    );
    const onOpenChange = vi.fn();
    const dialog = (balanceCents: number | null): React.JSX.Element => (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AddPrepaidMoneyDialog
            tokenId="tok_1"
            balanceCents={balanceCents}
            currency="USD"
            onOpenChange={onOpenChange}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(dialog(500));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'tokens.addMoney' }));
    expect(await screen.findByText('tokens.addMoneyNotPrepaid')).toBeTruthy();
    // The page reads the RFID card again: the dialog keeps the message and offers no second try.
    rerender(dialog(null));
    expect(screen.getByRole('button', { name: 'tokens.addMoney' }).hasAttribute('disabled')).toBe(
      true,
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('sends the amount with one request id, also when it is tried again', async () => {
    postMock
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValue({ prepaidBalanceCents: 1500 });
    const onOpenChange = vi.fn();
    wrap(
      <AddPrepaidMoneyDialog
        tokenId="tok_1"
        balanceCents={500}
        currency="USD"
        onOpenChange={onOpenChange}
      />,
    );
    const submit = (): void => {
      fireEvent.click(screen.getByRole('button', { name: 'tokens.addMoney' }));
    };
    submit();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '10' } });
    submit();
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    submit();
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(postMock.mock.calls[0]).toEqual([
      '/v1/tokens/tok_1/prepaid-money',
      { amountCents: 1000, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) as string },
    ]);
    expect(postMock.mock.calls[1]).toEqual(postMock.mock.calls[0]);
  });

  it('is a new request when the amount changes after a lost answer', async () => {
    postMock
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValue({ prepaidBalanceCents: 2500 });
    wrap(
      <AddPrepaidMoneyDialog
        tokenId="tok_1"
        balanceCents={500}
        currency="USD"
        onOpenChange={vi.fn()}
      />,
    );
    for (const [value, calls] of [
      ['10', 1],
      ['20', 2],
    ] as const) {
      fireEvent.change(screen.getByRole('textbox'), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'tokens.addMoney' }));
      await waitFor(() => {
        expect(postMock).toHaveBeenCalledTimes(calls);
      });
      if (calls === 1) await screen.findByRole('alert');
    }
    const [first, second] = postMock.mock.calls.map(
      (call) => call[1] as { amountCents: number; requestId: string },
    );
    expect([first?.amountCents, second?.amountCents]).toEqual([1000, 2000]);
    expect(second?.requestId).not.toBe(first?.requestId);
  });
});

describe('AddPrepaidMoneyDialog after a lost answer', () => {
  const dialog = (balanceCents: number | null): React.JSX.Element => (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <AddPrepaidMoneyDialog
          tokenId="tok_1"
          balanceCents={balanceCents}
          currency="USD"
          onOpenChange={vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const limit = (): Error =>
    new ApiError(409, {
      error: 'Too much',
      code: 'PREPAID_BALANCE_LIMIT',
      details: { field: 'amountCents', maxCents: 100_000_000 },
    });
  async function send(value: string, calls: number): Promise<void> {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    fireEvent.change(screen.getByRole('textbox'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'tokens.addMoney' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(calls);
      expect(screen.getByRole('button', { name: 'tokens.addMoney' }).hasAttribute('disabled')).toBe(
        false,
      );
    });
  }
  const ids = (): string[] =>
    postMock.mock.calls.map((call) => (call[1] as { requestId: string }).requestId);

  it('repeats its request when the amount is typed again, also after another one', async () => {
    postMock
      .mockRejectedValueOnce(new Error('lost'))
      .mockRejectedValueOnce(limit())
      .mockRejectedValueOnce(new Error('lost'))
      .mockResolvedValue({ prepaidBalanceCents: 1500 });
    render(dialog(500));
    await send('10', 1);
    await send('20', 2);
    await send('10.00', 3);
    await send('10', 4);
    const [first, other, again, last] = ids();
    expect(other).not.toBe(first);
    expect([again, last]).toEqual([first, first]);
  });

  it('is a new request after a refusal', async () => {
    postMock.mockRejectedValue(limit());
    render(dialog(500));
    await send('10', 1);
    await send('10', 2);
    expect(new Set(ids()).size).toBe(2);
  });

  it('names the largest balance at the field, until the amount changes', async () => {
    postMock.mockRejectedValue(limit());
    render(dialog(500));
    await send('10', 1);
    expect(screen.getByText(/^tokens\.addMoneyAboveLimit .*1,000,000\.00/)).toBeTruthy();
    expect(screen.getByRole('textbox').getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '5' } });
    expect(screen.queryByText(/addMoneyAboveLimit/)).toBeNull();
  });

  it('can be repeated when the RFID card is not prepaid any more', async () => {
    postMock.mockRejectedValueOnce(new Error('lost')).mockResolvedValue({
      prepaidBalanceCents: null,
    });
    const { rerender } = render(dialog(500));
    await send('10', 1);
    rerender(dialog(null));
    fireEvent.click(screen.getByRole('button', { name: 'tokens.addMoney' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
    });
    expect(ids()[1]).toBe(ids()[0]);
  });
});

describe('UnusableCardConfirm', () => {
  const refused = (code: string): Error => {
    const Refusal = ApiError as unknown as new () => Error;
    return Object.assign(new Refusal(), {
      body: { code, details: { idToken: 'CARD-7', state: 'expired' } },
    });
  };

  it('names the RFID card and its status, and refunds only when confirmed', () => {
    const onConfirm = vi.fn();
    wrap(
      <UnusableCardConfirm
        error={refused('PREPAID_CARD_UNUSABLE')}
        isPending={false}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/CARD-7.*tokens\.expiredBadge/)).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'payments.unusableCard.confirm' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for another refusal', () => {
    expect(unusableCardOf(refused('PREPAID_CARD_MOVED'))).toBeNull();
  });
});
