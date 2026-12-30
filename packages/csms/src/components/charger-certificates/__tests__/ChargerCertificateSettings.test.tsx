// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChargerAuthority, Readiness, ServerRoot } from '../authority';

const { apiMock, granted } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
  granted: new Set<string>(),
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key} ${Object.values(values).join(' ')}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: apiMock,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/depot-systems/use-proof-step', () => ({
  useProofStep: () => ({
    needed: true,
    proof: { kind: 'password', password: 'pw' },
    reset: vi.fn(),
    ready: () => true,
    failed: vi.fn(),
    field: () => null,
  }),
  proofBody: () => ({ proof: { kind: 'password', password: 'pw' } }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/navigation/route-access', () => ({ useCanOpenPath: () => () => true }));
vi.mock('@/hooks/use-page-size', () => ({ usePageSize: () => 10 }));

import { ChargerCertificateSettings } from '../ChargerCertificateSettings';
import { commonNameOf, splitCertificates } from '../authority';
import { ApiError } from '@/lib/api';
import { MemoryRouter } from 'react-router';

const PEM = (body: string): string =>
  `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
/** A certificate with the start of a private key behind it. */
const WITH_KEY = `${PEM('LEAF')}\n-----BEGIN PRIVATE KEY-----`;
const authority = (change: Partial<ChargerAuthority> = {}): ChargerAuthority => ({
  id: 'cca_1',
  status: 'signing',
  source: 'generated',
  rsaOnly: false,
  signsByHand: false,
  keyType: 'ec',
  organizationName: 'VoltPark GmbH',
  subject: 'CN=Charger CA 2026, O=VoltPark GmbH',
  fingerprint: 'AA:BB',
  validTo: '2036-12-24T12:00:00.000Z',
  certificate: PEM('AA'),
  stations: 298,
  lastCertificateEnds: '2027-12-01T12:00:00.000Z',
  onlyWayIn: 0,
  mayStillSwitch: 0,
  ...change,
});
const READY: Readiness = {
  ready: true,
  signsByHand: false,
  checks: [{ check: 'tls', state: 'ok', reason: null, detail: null }],
};
let authorities: ChargerAuthority[];
let roots: ServerRoot[];
let readiness: Readiness;

function show(settings: Record<string, unknown> = { 'company.name': 'VoltPark GmbH' }): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <ChargerCertificateSettings settings={settings} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  granted.clear();
  for (const p of ['certificates:read', 'settings.system:read', 'settings.system:write']) {
    granted.add(p);
  }
  authorities = [];
  roots = [];
  readiness = {
    ready: false,
    signsByHand: false,
    checks: [
      { check: 'tls', state: 'ok', reason: null, detail: null },
      { check: 'authority', state: 'problem', reason: 'no_authority', detail: null },
    ],
  };
  apiMock.get.mockImplementation((url: string) => {
    if (url.endsWith('/readiness')) return Promise.resolve(readiness);
    if (url.endsWith('/csms-root')) return Promise.resolve({ certificates: '' });
    if (url.endsWith('/charger-server-roots')) {
      return Promise.resolve({ data: roots });
    }
    return Promise.resolve({ data: authorities });
  });
  apiMock.post.mockReset();
  apiMock.put.mockReset();
});
afterEach(cleanup);

describe('the setup of charger certificates', () => {
  it('shows each check with its reason and creates an authority for the company', async () => {
    show();
    await screen.findByText('chargerCertificates.setup.ok.tls');
    expect(screen.getByTestId('check-authority').dataset['state']).toBe('problem');
    expect(screen.getByLabelText(/form.organization/)).toHaveProperty('value', 'VoltPark GmbH');
    apiMock.post.mockResolvedValue({ data: [authority()] });
    fireEvent.click(screen.getByRole('button', { name: /createAuthority/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /createAuthority/ }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/settings/charger-certificate-authority', {
        organizationName: 'VoltPark GmbH',
        rsaOnly: false,
        proof: { kind: 'password', password: 'pw' },
      });
    });
    await screen.findByText('Charger CA 2026');
  });

  it('says that a private key does not belong into Certificate, and checks nothing', async () => {
    show();
    fireEvent.click(await screen.findByRole('radio', { name: 'chargerCertificates.form.import' }));
    const field = screen.getByLabelText(/^chargerCertificates.form.certificate/);
    fireEvent.change(field, { target: { value: WITH_KEY } });
    screen.getByText('errors.CERTIFICATE_ONLY');
    expect(screen.getByRole('button', { name: /importAuthority/ })).toHaveProperty(
      'disabled',
      true,
    );
    // The next text is checked, and it is the only one that was sent.
    apiMock.post.mockResolvedValue({ problem: 'not_an_authority' });
    fireEvent.change(field, { target: { value: PEM('SUB') } });
    await screen.findByText('chargerCertificates.form.problem.not_an_authority');
    expect(screen.queryByText('errors.CERTIFICATE_ONLY')).toBeNull();
    expect(apiMock.post).toHaveBeenCalledTimes(1);
  });

  it('checks an import before it can be saved, and sends one certificate in each field', async () => {
    show();
    fireEvent.click(await screen.findByRole('radio', { name: 'chargerCertificates.form.import' }));
    const save = () => screen.getByRole('button', { name: /importAuthority/ });
    expect(save()).toHaveProperty('disabled', true);
    apiMock.post.mockResolvedValue({ problem: 'wrong_password' });
    fireEvent.change(screen.getByLabelText(/^chargerCertificates.form.certificate/), {
      target: { value: `${PEM('SUB')}\n${PEM('ROOT')}` },
    });
    fireEvent.change(screen.getByLabelText(/^chargerCertificates.form.privateKey/), {
      target: { value: 'KEY' },
    });
    await screen.findByText('chargerCertificates.form.problem.wrong_password');
    expect(save()).toHaveProperty('disabled', true);

    apiMock.post.mockResolvedValue({
      problem: null,
      subject: 'CN=Company Chargers',
      issuer: 'CN=Company Root',
      fingerprint: 'AA:BB',
      validTo: '2039-03-03T12:00:00.000Z',
      hasNameConstraints: false,
    });
    fireEvent.change(screen.getByLabelText(/^chargerCertificates.form.password/), {
      target: { value: 'secret' },
    });
    await screen.findByText('chargerCertificates.form.keyBelongs');
    expect(screen.getByTestId('check-names').dataset['state']).toBe('warning');
    const body = {
      organizationName: 'VoltPark GmbH',
      rsaOnly: false,
      certificate: PEM('SUB'),
      chain: [PEM('ROOT')],
      privateKey: 'KEY',
      password: 'secret',
    };
    expect(apiMock.post).toHaveBeenLastCalledWith(
      '/v1/settings/charger-certificate-authority/check',
      body,
    );
    apiMock.put.mockResolvedValue({ data: [authority({ source: 'imported' })] });
    fireEvent.click(save());
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /importAuthority/ }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/charger-certificate-authority', {
        ...body,
        proof: { kind: 'password', password: 'pw' },
      });
    });
  });

  it('imports an authority without its private key, and says what that means', async () => {
    show();
    fireEvent.click(await screen.findByRole('radio', { name: 'chargerCertificates.form.import' }));
    apiMock.post.mockResolvedValue({
      problem: null,
      subject: 'CN=Company Chargers',
      issuer: 'CN=Company Chargers',
      fingerprint: 'AA:BB',
      validTo: '2039-03-03T12:00:00.000Z',
      hasNameConstraints: true,
    });
    fireEvent.change(screen.getByLabelText(/^chargerCertificates.form.certificate/), {
      target: { value: PEM('ROOT') },
    });
    await screen.findByText('chargerCertificates.form.byHandDetail');
    expect(screen.queryByLabelText(/form.password/)).toBeNull();
    expect(screen.queryByText('chargerCertificates.form.keyBelongs')).toBeNull();
    apiMock.put.mockResolvedValue({ data: [authority({ source: 'imported', signsByHand: true })] });
    fireEvent.click(screen.getByRole('button', { name: /importAuthority/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /importAuthority/ }));
    await screen.findByText('chargerCertificates.signsByHand');
    expect(apiMock.put.mock.calls[0]?.[1]).not.toHaveProperty('privateKey');
  });

  it('says when something ends the encryption before the OCPP server', async () => {
    readiness.checks.push({
      check: 'direct',
      state: 'problem',
      reason: 'encryption_ends_before',
      detail: 'wss://ocpp.example.com',
    });
    show();
    await screen.findByText('chargerCertificates.setup.notDirect');
  });

  it('offers the root certificate of the server only while it is not known', async () => {
    readiness.checks.push({
      check: 'server_root',
      state: 'problem',
      reason: 'root_unknown',
      detail: null,
    });
    show();
    await screen.findByText('settings.localControllerRootCa.title');
  });

  it.each([[false], [true]])(
    'says why the checks are missing for a role without certificates (authority: %s)',
    async (exists) => {
      granted.delete('certificates:read');
      authorities = exists ? [authority()] : [];
      show();
      await screen.findByText('chargerCertificates.setup.checksNotAllowed');
      expect(screen.queryByText('common.retry')).toBeNull();
      expect(apiMock.get.mock.calls.flat().join()).not.toContain('/readiness');
    },
  );

  it.each([[false], [true]])(
    'says that the checks could not be read, and tries again (authority: %s)',
    async (exists) => {
      authorities = exists ? [authority()] : [];
      const answer = apiMock.get.getMockImplementation();
      let fails = true;
      apiMock.get.mockImplementation((url: string) =>
        url.endsWith('/readiness') && fails
          ? Promise.reject(new Error('down'))
          : (answer?.(url) as unknown),
      );
      show();
      const retry = await screen.findByRole('button', { name: 'common.retry' });
      fails = false;
      fireEvent.click(retry);
      await screen.findByText('chargerCertificates.setup.ok.tls');
    },
  );

  it('shows a reader no way to change anything', async () => {
    granted.delete('settings.system:write');
    show();
    await screen.findByText('chargerCertificates.setup.ok.tls');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the authority in use', () => {
  beforeEach(() => {
    readiness = READY;
    authorities = [
      authority(),
      authority({
        id: 'cca_0',
        status: 'trusted',
        stations: 124,
        onlyWayIn: 120,
        mayStillSwitch: 2,
      }),
      authority({ id: 'cca_x', status: 'removed', subject: 'CN=Gone' }),
    ];
  });

  it('shows who signs and who is still trusted, and hides the setup', async () => {
    show();
    const signing = await screen.findByTestId('authority-cca_1');
    expect(within(signing).getByText('298')).toBeTruthy();
    expect(within(signing).queryByRole('button', { name: /stopTrusting/ })).toBeNull();
    expect(screen.queryByText('CN=Gone')).toBeNull();
    expect(screen.queryByText('chargerCertificates.setup.title')).toBeNull();
  });

  it('names the chargers it would lock out before the trust ends', async () => {
    show();
    const row = await screen.findByTestId('authority-cca_0');
    fireEvent.click(within(row).getByRole('button', { name: /stopTrusting/ }));
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText('chargerCertificates.stopLocksOut 120');
    within(dialog).getByText('chargerCertificates.stopMayStillSwitch 2');
    apiMock.post.mockResolvedValue({ data: [authority()] });
    fireEvent.click(within(dialog).getByRole('button', { name: /stopTrusting/ }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/settings/charger-certificate-authority/cca_0/stop-trusting',
        { proof: { kind: 'password', password: 'pw' }, onlyWayIn: 120, mayStillSwitch: 2 },
      );
    });
  });

  it('shows the new numbers when they changed, and stops only with those', async () => {
    show();
    const row = await screen.findByTestId('authority-cca_0');
    fireEvent.click(within(row).getByRole('button', { name: /stopTrusting/ }));
    const dialog = await screen.findByRole('dialog');
    apiMock.post.mockRejectedValueOnce(new ApiError(409, { code: 'CERTIFICATE_COUNT_CHANGED' }));
    authorities = authorities.map((ca) => (ca.id === 'cca_0' ? { ...ca, onlyWayIn: 121 } : ca));
    fireEvent.click(within(dialog).getByRole('button', { name: /stopTrusting/ }));
    await within(dialog).findByText('chargerCertificates.stopLocksOut 121');
    apiMock.post.mockResolvedValue({ data: [authority()] });
    fireEvent.click(within(dialog).getByRole('button', { name: /stopTrusting/ }));
    await waitFor(() => {
      expect(apiMock.post.mock.calls.at(-1)?.[1]).toMatchObject({ onlyWayIn: 121 });
    });
  });

  it.each([
    [19, null],
    [20, 'limitReached 20 20'],
    [21, 'limitPassed 21 20'],
  ])('says what the Local Controllers take: %i trusted', async (count, text) => {
    const old = (i: number, change: Partial<ChargerAuthority> = {}) =>
      authority({ id: `cca_old${String(i)}`, status: 'trusted', stations: 0, ...change });
    authorities = [
      authority(),
      ...Array.from({ length: count - 1 }, (_, i) => old(i)),
      // In no list of a controller, so neither counts.
      old(98, { validTo: '2020-01-01T00:00:00.000Z' }),
      old(99, { status: 'removed' }),
    ];
    show();
    await screen.findByTestId('authority-cca_1');
    expect(screen.queryByText(/chargerCertificates\.limit/)?.textContent ?? null).toBe(
      text == null ? null : `chargerCertificates.${text}`,
    );
  });

  it('replaces it with the same form', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'chargerCertificates.replace' }));
    expect(screen.getByRole('radio', { name: 'chargerCertificates.form.import' })).toBeTruthy();
  });

  it('adds a second authority for chargers that know only RSA, and may stop trusting it', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'chargerCertificates.addRsa' }));
    await screen.findByText('chargerCertificates.form.rsaHelp');
    const rsa = authority({ id: 'cca_rsa', rsaOnly: true, keyType: 'rsa' });
    apiMock.post.mockResolvedValue({ data: [rsa, ...authorities] });
    fireEvent.click(screen.getByRole('button', { name: /createAuthority/ }));
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText('chargerCertificates.form.confirmRsa');
    fireEvent.click(within(dialog).getByRole('button', { name: /createAuthority/ }));
    const row = await screen.findByTestId('authority-cca_rsa');
    expect(apiMock.post.mock.calls[0]?.[1]).toMatchObject({ rsaOnly: true });
    within(row).getByText('chargerCertificates.rsaOnly');
    within(row).getByRole('button', { name: /stopTrusting/ });
    screen.getByRole('button', { name: 'chargerCertificates.replaceRsa' });
  });

  it('offers no second one beside an RSA authority for all chargers', async () => {
    authorities = [authority({ keyType: 'rsa' })];
    show();
    await screen.findByRole('button', { name: 'chargerCertificates.replace' });
    expect(screen.queryByRole('button', { name: 'chargerCertificates.addRsa' })).toBeNull();
  });

  it('turns the automatic renewal off only after a confirmation', async () => {
    show();
    const toggle = await screen.findByRole('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(apiMock.put).not.toHaveBeenCalled();
  });
});

describe('the texts of a certificate', () => {
  it('reads the common name, escaped commas included', () => {
    expect(commonNameOf('CN=Root\\, West, O=Example')).toBe('Root, West');
    expect(commonNameOf('O=Example')).toBe('O=Example');
  });
  it('gives the API what is no certificate as it is', () => {
    expect(splitCertificates('nonsense')).toEqual({ certificate: 'nonsense', chain: [] });
  });
});

describe('the roots of the server', () => {
  const root = (change: Partial<ServerRoot> = {}): ServerRoot => ({
    id: 'srt_1',
    rootFor: 'server',
    subject: 'CN=Next Root, O=VoltPark GmbH',
    fingerprint: 'CC:DD',
    validTo: '2040-12-24T12:00:00.000Z',
    certificate: PEM('NEXT'),
    inUse: false,
    chargers: { proven: 12, gone: 8, notKnown: 320, checked: 0 },
    serverCertificate: null,
    ready: false,
    ...change,
  });
  beforeEach(() => {
    readiness = READY;
    authorities = [authority()];
  });

  it('says what is missing before the certificate may change, and turns green with nothing', async () => {
    roots = [root()];
    show();
    await screen.findByText('chargerCertificates.roots.gone 8 Next Root');
    screen.getByText('chargerCertificates.roots.notKnown 320 Next Root');
    screen.getByText('chargerCertificates.roots.certificateMissing');
    within(screen.getByTestId('server-root-srt_1')).getByText(
      'chargerCertificates.roots.haveIt 12 340',
    );
    cleanup();
    // Every charger has it, and the certificate would still shut them out.
    const all = { proven: 340, gone: 0, notKnown: 0, checked: 0 };
    const validTo = '2027-12-24T12:00:00.000Z';
    roots = [root({ chargers: all, serverCertificate: { validTo, problem: 'other_host' } })];
    show();
    await screen.findByText('chargerCertificates.roots.serverProblem.other_host');
    screen.getByText('chargerCertificates.roots.lackTitle');
    expect(screen.queryByText(/roots.(gone|notKnown|ready|showOthers)/)).toBeNull();
    cleanup();
    roots = [root({ chargers: all, serverCertificate: { validTo, problem: null }, ready: true })];
    show();
    await screen.findByText('chargerCertificates.roots.ready Next Root');
    expect(screen.queryByText('chargerCertificates.roots.lackTitle')).toBeNull();
    cleanup();
    // The one in use and the one of a gateway hold no change back.
    roots = [root({ inUse: true }), root({ id: 'srt_2', rootFor: 'gateway' })];
    show();
    await screen.findByTestId('server-root-srt_2');
    expect(screen.queryByText(/roots.(lackTitle|ready)/)).toBeNull();
  });

  it('names Local Controllers, and where a charger behind one in Universal mode needs it', async () => {
    roots = [root()];
    show();
    const row = { isOnline: true, state: 'not_known', checked: false };
    const button = await screen.findByRole('button', { name: /showOthers/ });
    apiMock.get.mockResolvedValue({
      data: [
        { ...row, stationId: 'sta_1', name: 'LC-1', type: 'controller', checkable: false },
        { ...row, stationId: 'sta_2', name: 'CS-2', type: 'behind_controller', checkable: true },
      ],
      total: 2,
    });
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog');
    const link = await within(dialog).findByRole('link', { name: 'LC-1' });
    expect(link.getAttribute('href')).toBe('/local-controllers/sta_1');
    within(dialog).getByText('chargerCertificates.roots.type.controller');
    within(dialog).getByText('chargerCertificates.roots.type.behind_controller');
    fireEvent.click(within(dialog).getByRole('button', { name: /checkOnSite/ }));
    await screen.findByText('chargerCertificates.roots.checkControllerDescription CS-2 Next Root');
  });

  it('names the chargers it is not proven on', async () => {
    roots = [root()];
    show();
    const others = [
      {
        stationId: 'sta_1',
        name: 'CS-LOST',
        type: 'charger',
        isOnline: true,
        state: 'gone',
        checkable: false,
        checked: false,
      },
      {
        stationId: 'sta_2',
        name: 'CS-SILENT',
        type: 'charger',
        isOnline: false,
        state: 'not_known',
        checkable: true,
        checked: false,
      },
      {
        stationId: 'sta_3',
        name: 'CS-SEEN',
        type: 'charger',
        isOnline: true,
        state: 'not_known',
        checkable: true,
        checked: true,
      },
    ];
    const button = await screen.findByRole('button', { name: /showOthers/ });
    apiMock.get.mockResolvedValue({ data: others, total: 328 });
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog');
    const link = await within(dialog).findByRole('link', { name: 'CS-LOST' });
    expect(link.getAttribute('href')).toBe('/stations/sta_1');
    within(dialog).getByText('chargerCertificates.roots.state.gone');
    within(dialog).getByText('chargerCertificates.roots.state.notKnown');
    within(dialog).getByText('chargerCertificates.roots.offline');
    within(dialog).getByText('chargerCertificates.roots.state.checked');
    // Only one that lists no roots, and only by somebody who may change them.
    expect(within(dialog).getAllByRole('button', { name: /takeCheckBack/ })).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: /checkOnSite/ }));
    await screen.findByText('chargerCertificates.roots.checkDescription CS-SILENT Next Root');
    const saved = [
      root({ chargers: { proven: 339, gone: 0, notKnown: 0, checked: 1 }, ready: true }),
    ];
    apiMock.post.mockResolvedValue({ data: saved });
    fireEvent.click(screen.getAllByRole('button', { name: /checkOnSite/ }).at(-1) as HTMLElement);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/settings/charger-server-roots/srt_1/chargers/sta_2/check',
        { checked: true, proof: { kind: 'password', password: 'pw' } },
      );
    });
    await waitFor(() => {
      expect(screen.queryByText(/roots.checkDescription/)).toBeNull();
    });
    screen.getByText('chargerCertificates.roots.checkedByHand 1');
    fireEvent.click(within(dialog).getByRole('button', { name: /next/ }));
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith(
        '/v1/settings/charger-server-roots/srt_1/chargers?page=2&limit=10',
      );
    });
  });

  it('takes the next server certificate and says why chargers would refuse it', async () => {
    roots = [root()];
    show();
    fireEvent.click(await screen.findByRole('button', { name: /addServerCertificate/ }));
    const dialog = await screen.findByRole('dialog');
    const save = () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /addServerCertificate/ }));
    };
    save();
    within(dialog).getByText('validation.required');
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/^chargerCertificates.roots.serverCert/), {
      target: { value: PEM('SERVER') },
    });
    apiMock.post.mockRejectedValueOnce(
      new ApiError(400, { code: 'CHARGER_SERVER_CERTIFICATE_INVALID', problem: 'other_root' }),
    );
    save();
    await within(dialog).findByText('chargerCertificates.roots.serverProblem.other_root');
    const chargers = { proven: 340, gone: 0, notKnown: 0, checked: 0 };
    apiMock.post.mockResolvedValue({ data: [root({ chargers, ready: true })] });
    save();
    await screen.findByText('chargerCertificates.roots.ready Next Root');
    expect(apiMock.post).toHaveBeenLastCalledWith(
      '/v1/settings/charger-server-roots/srt_1/server-certificate',
      { serverCertificate: PEM('SERVER'), proof: { kind: 'password', password: 'pw' } },
    );
  });

  it('sends no private key that was pasted with the root or with the server certificate', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: /roots.add/ }));
    const dialog = await screen.findByRole('dialog');
    const save = () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /roots.add/ }));
    };
    const root = within(dialog).getByLabelText(/^chargerCertificates.roots.certificate/);
    const server = within(dialog).getByLabelText(/^chargerCertificates.roots.serverCertificate/);
    fireEvent.change(root, { target: { value: WITH_KEY } });
    within(dialog).getByText('errors.CERTIFICATE_ONLY');
    save();
    fireEvent.change(root, { target: { value: PEM('ROOT') } });
    fireEvent.change(server, { target: { value: WITH_KEY } });
    within(dialog).getByText('errors.CERTIFICATE_ONLY');
    save();
    expect(apiMock.post).not.toHaveBeenCalled();
    // The field of the server is not sent for a gateway.
    fireEvent.change(within(dialog).getByLabelText(/roots.for/), { target: { value: 'gateway' } });
    apiMock.post.mockResolvedValue({ data: [] });
    save();
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledTimes(1);
    });
  });

  it('adds one with a fresh proof and names what is wrong with it', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: /roots.add/ }));
    const dialog = await screen.findByRole('dialog');
    const save = () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /roots.add/ }));
    };
    save();
    within(dialog).getByText('validation.required');
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/^chargerCertificates.roots.certificate/), {
      target: { value: PEM('LEAF') },
    });
    fireEvent.change(
      within(dialog).getByLabelText(/^chargerCertificates.roots.serverCertificate/),
      {
        target: { value: PEM('SERVER') },
      },
    );
    apiMock.post.mockRejectedValueOnce(
      new ApiError(400, { code: 'CHARGER_SERVER_CERTIFICATE_INVALID', problem: 'unreadable' }),
    );
    save();
    // The one of the server, not the root.
    await within(dialog).findByText('chargerCertificates.roots.serverProblem.unreadable');
    expect(within(dialog).queryByText(/roots.problem/)).toBeNull();
    expect(apiMock.post).toHaveBeenLastCalledWith(
      '/v1/settings/charger-server-roots',
      expect.objectContaining({ serverCertificate: PEM('SERVER') }),
    );
    // A gateway has none.
    fireEvent.change(within(dialog).getByLabelText(/roots.for/), { target: { value: 'gateway' } });
    expect(
      within(dialog).queryByLabelText(/^chargerCertificates.roots.serverCertificate/),
    ).toBeNull();
    apiMock.post.mockRejectedValueOnce(
      new ApiError(400, { code: 'CHARGER_SERVER_ROOT_INVALID', problem: 'not_a_root' }),
    );
    save();
    await within(dialog).findByText('chargerCertificates.roots.problem.not_a_root');
    apiMock.post.mockResolvedValue({ data: [root({ rootFor: 'gateway' })] });
    save();
    await screen.findByTestId('server-root-srt_1');
    expect(apiMock.post).toHaveBeenLastCalledWith('/v1/settings/charger-server-roots', {
      rootFor: 'gateway',
      certificate: PEM('LEAF'),
      proof: { kind: 'password', password: 'pw' },
    });
  });

  it('removes one after a confirmation, and shows a reader no button', async () => {
    roots = [root()];
    show();
    const row = await screen.findByTestId('server-root-srt_1');
    // Installing takes the permissions of an installation.
    expect(within(row).queryByRole('button', { name: /roots.install/ })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: /roots.remove/ }));
    const dialog = await screen.findByRole('dialog');
    apiMock.post.mockResolvedValue({ data: [] });
    fireEvent.click(within(dialog).getByRole('button', { name: /roots.remove/ }));
    await screen.findByText('chargerCertificates.roots.none');
    cleanup();
    granted.delete('settings.system:write');
    show();
    await screen.findByTestId('server-root-srt_1');
    expect(screen.queryByRole('button', { name: /roots.(add|remove)/ })).toBeNull();
  });
});
