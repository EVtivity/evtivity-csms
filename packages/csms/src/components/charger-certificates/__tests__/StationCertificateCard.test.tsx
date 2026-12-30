// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, granted } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn() },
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

import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import zh from '@/i18n/locales/zh.json';
import { StationCertificateCard } from '../StationCertificateCard';
import {
  currentText,
  runSteps,
  type InstallRunView,
  type StationCertificate,
} from '../station-certificate';

const AT = '2026-12-24T10:42:05.000Z';
const run = (change: Partial<InstallRunView> = {}): InstallRunView => ({
  id: 'cin_1',
  kind: 'install',
  state: 'returning',
  reason: null,
  detail: null,
  cancellable: false,
  awaySince: null,
  keepsProfile: true,
  keepsCertificate: true,
  startedBy: 'operator',
  startedByName: 'Dana Meyer',
  authorityName: 'CN=VoltPark Charger Authority, O=VoltPark',
  certificateValidTo: '2027-12-24T12:00:00.000Z',
  createdAt: AT,
  stateSince: AT,
  requestedAt: AT,
  signedAt: '2026-12-24T10:42:09.000Z',
  installedAt: '2026-12-24T10:42:14.000Z',
  finishedAt: null,
  ...change,
});
const certificate = (change: Partial<StationCertificate> = {}): StationCertificate => ({
  device: {
    id: 'sta_1',
    name: 'CITY-AC-01',
    type: 'charger',
    model: null,
    siteId: null,
    siteName: null,
    online: true,
    status: 'none',
    validTo: null,
    renewedAt: null,
    nextRenewal: { kind: 'none', at: null },
    failedRenewals: 0,
    installation: null,
    notSupported: null,
    mayStillSwitchUntil: null,
  },
  securityProfile: 2,
  ocppProtocol: 'ocpp2.1',
  support: 'supported',
  supportCheckedAt: null,
  problem: null,
  needsInterface: false,
  trustsServer: true,
  charging: false,
  activeCertificates: 0,
  canAllowExpired: false,
  expiredAllowedUntil: null,
  run: null,
  ...change,
});

function show(value: StationCertificate): void {
  apiMock.get.mockResolvedValue(value);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <StationCertificateCard stationId="sta_1" timezone="UTC" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const button = (name: string) => screen.findByRole('button', { name: new RegExp(name) });

beforeEach(() => {
  apiMock.post.mockReset();
  granted.clear();
  for (const p of [
    'certificates:read',
    'certificates:write',
    'stations:write',
    'settings.stationConfig:write',
  ]) {
    granted.add(p);
  }
});
afterEach(cleanup);

describe('the card of a Local Controller', () => {
  const ofController = (change: Partial<StationCertificate> = {}): StationCertificate => {
    const value = certificate(change);
    return { ...value, device: { ...value.device, type: 'controller' } };
  };

  it('asks for the words of a controller wherever a text speaks of the charger', async () => {
    show(ofController({ run: run({ state: 'failed', reason: 'back_on_old_profile' }) }));
    await screen.findByText('chargerCertificates.reason.back_on_old_profile controller');
    screen.getByText('chargerCertificates.stays.title controller');
    fireEvent.click(await button('chargerCertificates.installCertificate'));
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText('chargerCertificates.install.supported controller');
    cleanup();
    // A charger keeps its own.
    show(certificate({ run: run({ state: 'failed', reason: 'back_on_old_profile' }) }));
    await screen.findByText('chargerCertificates.reason.back_on_old_profile');
  });

  it('has such a text in every language, and none of them speaks of the charger', () => {
    type Texts = { [key: string]: Texts | string };
    const flat = (texts: Texts, prefix = ''): [string, string][] =>
      Object.entries(texts).flatMap(([key, value]) =>
        typeof value === 'string' ? [[prefix + key, value]] : flat(value, `${prefix}${key}.`),
      );
    const CHARGER = { en: /\bcharger\b/i, de: /\bLadestation\b/, es: /\bcargador\b/i };
    const LOCALES = { en, de, es, zh, 'zh-TW': zhTW };
    const names = Object.entries(LOCALES).map(([language, locale]) => {
      const texts = new Map(flat(locale.chargerCertificates));
      const base = (key: string) => key.replace(/_controller$/, '');
      const own = [...texts].filter(([key]) => base(key) !== key && texts.has(base(key)));
      for (const [key, text] of own) {
        const word = (CHARGER as Record<string, RegExp | undefined>)[language];
        if (word != null) expect(text, `${language} ${key}`).not.toMatch(word);
      }
      return own.map(([key]) => key);
    });
    expect(names[0]?.length).toBeGreaterThan(50);
    for (const other of names) expect(other).toEqual(names[0]);
  });
});

const states = (value: InstallRunView): string[] => runSteps(value).map((s) => s.state);

describe('the steps of an installation', () => {
  const early = { requestedAt: null, signedAt: null, installedAt: null };
  it.each<[string, Partial<InstallRunView>, string[]]>([
    ['queued', { state: 'queued', ...early }, ['current', 'open', 'open', 'open']],
    [
      'requested',
      { state: 'requested', ...early, requestedAt: AT },
      ['current', 'open', 'open', 'open'],
    ],
    ['signed', { state: 'signed', installedAt: null }, ['done', 'done', 'current', 'open']],
    ['waiting for the car', { state: 'installed' }, ['done', 'done', 'done', 'current']],
    ['not back', { state: 'not_back' }, ['done', 'done', 'done', 'current']],
    ['done', { state: 'done', finishedAt: AT }, ['done', 'done', 'done', 'done']],
    ['refused', { state: 'failed', installedAt: null }, ['done', 'done', 'failed', 'open']],
    ['back on the old profile', { state: 'failed' }, ['done', 'done', 'done', 'failed']],
    [
      'no request',
      { state: 'failed', ...early, requestedAt: AT },
      ['failed', 'open', 'open', 'open'],
    ],
  ])('%s', (_name, change, expected) => {
    expect(states(run(change))).toEqual(expected);
  });

  it('says that a charger is away in its change, not that it waits for a connection', () => {
    expect(currentText(run({ awaySince: AT, reason: 'waiting_for_connection' }))).toMatch(/away$/);
    expect(currentText(run({ state: 'installed', reason: 'waiting_for_car' }))).toMatch(
      /waiting_for_car$/,
    );
    expect(currentText(run({ kind: 'renewal' }))).toMatch(/reconnecting$/);
  });
});

describe('the card of a charger', () => {
  it('shows the steps with their times while a certificate is installed', async () => {
    show(certificate({ run: run() }));
    const signed = await screen.findByTestId('step-signed-done');
    within(signed).getByText(
      'chargerCertificates.run.done.signed VoltPark Charger Authority Dec 24, 2027',
    );
    within(signed).getByText('10:42:09 AM');
    within(screen.getByTestId('step-back_online-current')).getByText(/run.now.returning/);
    screen.getByText(/Dana Meyer/);
    screen.getByText('chargerCertificates.run.untilDonePassword');
    // Too late to cancel, and nothing to start.
    expect(screen.queryByRole('button', { name: /cancelRun|installCertificate/ })).toBeNull();
  });

  it.each([
    [{ authorityName: null }, 'chargerCertificates.run.done.signedUntil Dec 24, 2027'],
    [
      { certificateValidTo: null },
      'chargerCertificates.run.done.signedBy VoltPark Charger Authority',
    ],
    [{ authorityName: null, certificateValidTo: null }, null],
  ])('leaves out what it does not know about the signature: %j', async (unknown, text) => {
    show(certificate({ run: run(unknown) }));
    const signed = await screen.findByTestId('step-signed-done');
    if (text != null) within(signed).getByText(text);
    else expect(within(signed).queryByText(/run\.done/)).toBeNull();
  });

  it('says to the second when it asked for the certificate functions, so Check Again shows', async () => {
    const missing = { support: 'not_supported', problem: 'not_supported' } as const;
    show(certificate({ ...missing, supportCheckedAt: AT }));
    await screen.findByText(/checkedOn Dec 24, 2026, 10:42:05 AM/);
    const later = new Date(new Date(AT).getTime() + 7000).toISOString();
    apiMock.post.mockResolvedValue(certificate({ ...missing, supportCheckedAt: later }));
    const before = screen.getByText(/checkedOn/).textContent;
    fireEvent.click(await button('checkAgain'));
    await waitFor(() => {
      expect(screen.getByText(/checkedOn/).textContent).not.toBe(before);
    });
  });

  it('leads to the request that waits for a signature', async () => {
    show(
      certificate({
        run: run({ state: 'requested', reason: 'waiting_for_signature', signedAt: null }),
      }),
    );
    await screen.findByText('chargerCertificates.run.waitingForSignature');
    const link = screen.getByText('chargerCertificates.run.signNow');
    expect(link.getAttribute('href')).toBe('/certificates?tab=requests');
  });

  it('keeps the button while only a root is on its way', async () => {
    show(certificate({ run: run({ kind: 'server_root', state: 'installed' }) }));
    await screen.findByText('chargerCertificates.rootRun');
    await button('installCertificate');
    expect(screen.queryByText('chargerCertificates.run.step.requested')).toBeNull();
  });

  it('cancels while the charger was not told to switch', async () => {
    show(certificate({ run: run({ state: 'requested', cancellable: true }) }));
    apiMock.post.mockResolvedValue(certificate());
    fireEvent.click(await button('cancelRun'));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/stations/sta_1/certificate-install/cancel',
        {},
      );
    });
  });

  it('says what stays in the charger after a failure', async () => {
    show(
      certificate({
        run: run({ state: 'failed', reason: 'back_on_old_profile', finishedAt: AT }),
        device: { ...certificate().device, mayStillSwitchUntil: '2027-12-24T12:00:00.000Z' },
      }),
    );
    await screen.findByText('chargerCertificates.reason.back_on_old_profile');
    for (const key of ['signIn', 'roots', 'certificate', 'profile']) {
      screen.getByText(`chargerCertificates.stays.${key}`);
    }
    screen.getByText('chargerCertificates.mayStillSwitchHelp');
    // The way out is a new installation.
    await button('installCertificate');
  });

  it.each([
    ['every certificate is revoked', { activeCertificates: 0 }, 'refused'],
    [
      'the only one has expired',
      { activeCertificates: 1, device: { ...certificate().device, status: 'expired' as const } },
      'refused',
    ],
    ['the old one still counts', { activeCertificates: 1 }, 'renewal'],
  ])('says after a failed renewal whether it can sign in: %s', async (_name, change, key) => {
    show(
      certificate({
        securityProfile: 3,
        run: run({ kind: 'renewal', state: 'failed', reason: 'certificate_revoked' }),
        ...change,
      }),
    );
    await screen.findByText(`chargerCertificates.stays.${key}`);
    const other = key === 'refused' ? 'renewal' : 'refused';
    expect(screen.queryByText(`chargerCertificates.stays.${other}`)).toBeNull();
  });

  it('offers no installation to a charger that can no longer sign in, and says the way back', async () => {
    show(certificate({ securityProfile: 3, activeCertificates: 0 }));
    await screen.findByText('chargerCertificates.lockedOut');
    expect(screen.queryByRole('button', { name: /renewNow|installCertificate/ })).toBeNull();
  });

  it.each([
    ['it still has a certificate', { activeCertificates: 1 }],
    [
      'it signs in with the certificate of its controller',
      { activeCertificates: 0, problem: 'behind_controller' as const },
    ],
  ])('keeps the button of a charger on profile 3 when %s', async (_name, change) => {
    show(certificate({ securityProfile: 3, ...change }));
    await button('renewNow');
    expect(screen.queryByText('chargerCertificates.lockedOut')).toBeNull();
  });

  it('tells the way back to the password only while the charger has not switched', async () => {
    show(certificate({ securityProfile: 3, activeCertificates: 1, run: run() }));
    await screen.findByText('chargerCertificates.run.untilDonePassword');
    expect(screen.queryByText(/run.fallback/)).toBeNull();
  });

  it('starts an installation from the dialog that says what will happen', async () => {
    show(certificate({ charging: true }));
    fireEvent.click(await button('installCertificate'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('check-support').dataset['state']).toBe('ok');
    within(dialog).getByText('chargerCertificates.install.trustsServer');
    within(dialog).getByText('chargerCertificates.install.car');
    apiMock.post.mockResolvedValue(certificate({ run: run({ state: 'queued' }) }));
    fireEvent.click(within(dialog).getByRole('button', { name: /installCertificate/ }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/sta_1/certificate-install', {});
    });
    await screen.findByTestId('step-requested-current');
  });

  it('asks a charger that was never asked, once', async () => {
    show(certificate({ support: 'unknown' }));
    apiMock.post.mockResolvedValue(
      certificate({ support: 'not_supported', problem: 'not_supported' }),
    );
    fireEvent.click(await button('installCertificate'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('chargerCertificates.reason.not_supported');
    expect(apiMock.post).toHaveBeenCalledTimes(1);
    expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/sta_1/certificate-install/check', {});
    expect(within(dialog).queryByRole('button', { name: /installCertificate/ })).toBeNull();
    // Nothing to confirm or to cancel: only Close.
    expect(within(dialog).queryByRole('button', { name: 'common.cancel' })).toBeNull();
  });

  it('takes the network interface of an OCPP 2.0.1 charger and warns about old controllers', async () => {
    show(certificate({ ocppProtocol: 'ocpp2.0.1', needsInterface: true }));
    fireEvent.click(await button('installCertificate'));
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText('chargerCertificates.install.controller201');
    fireEvent.change(within(dialog).getByLabelText(/networkInterface/), {
      target: { value: 'Wireless0' },
    });
    apiMock.post.mockResolvedValue(certificate());
    fireEvent.click(within(dialog).getByRole('button', { name: /installCertificate/ }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/sta_1/certificate-install', {
        ocppInterface: 'Wireless0',
      });
    });
  });

  it('says that a charger with OCPP 1.6 may need a visit', async () => {
    show(certificate({ ocppProtocol: 'ocpp1.6' }));
    fireEvent.click(await button('installCertificate'));
    within(await screen.findByRole('dialog')).getByText('chargerCertificates.install.fallback16');
  });

  it.each([
    ['its only way in', { securityProfile: 3 }, 'locksOut'],
    [
      'a Local Controller with the chargers behind it',
      { securityProfile: 3, device: { ...certificate().device, type: 'controller' as const } },
      'locksOutController controller',
    ],
    [
      'a charger that may still switch',
      { device: { ...certificate().device, mayStillSwitchUntil: AT } },
      'mayStillSwitch',
    ],
  ])('warns before it revokes %s', async (_name, change, warning) => {
    show(certificate({ activeCertificates: 2, ...change }));
    fireEvent.click(await button('revokeCertificate'));
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText(`chargerCertificates.revoke.${warning}`);
    apiMock.post.mockResolvedValue(certificate());
    fireEvent.click(within(dialog).getByRole('button', { name: /revokeCertificate/ }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/sta_1/certificate/revoke', {});
    });
  });

  it('allows an ended certificate after a confirmation, and says until when', async () => {
    show(certificate({ securityProfile: 3, canAllowExpired: true }));
    fireEvent.click(await button('allowExpired.button'));
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText('chargerCertificates.allowExpired.description');
    expect(apiMock.post).not.toHaveBeenCalled();
    apiMock.post.mockResolvedValue(certificate({ securityProfile: 3, expiredAllowedUntil: AT }));
    fireEvent.click(within(dialog).getByRole('button', { name: /allowExpired\.button/ }));
    await screen.findByText(/allowExpired\.until/);
    expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/sta_1/certificate/allow-expired', {});
    expect(screen.queryByRole('button', { name: /allowExpired\.button/ })).toBeNull();
  });

  it.each([1, 2])('says that a charger on profile %i still has its password', async (profile) => {
    show(certificate({ securityProfile: profile, activeCertificates: 1 }));
    fireEvent.click(await button('revokeCertificate'));
    within(await screen.findByRole('dialog')).getByText('chargerCertificates.revoke.password');
  });

  it('shows the status but no button without the three permissions', async () => {
    for (const missing of [
      'certificates:write',
      'stations:write',
      'settings.stationConfig:write',
    ]) {
      granted.delete(missing);
      show(certificate({ activeCertificates: 1 }));
      await screen.findByText('chargerCertificates.health.none');
      expect(screen.queryByRole('button')).toBeNull();
      cleanup();
      granted.add(missing);
    }
  });

  it.each([
    ['names the chargers behind the controller', 2, 'revoke.behind'],
    ['counts them when there are many', 6, 'revoke.behindMany'],
  ])('%s that sign in with a certificate, before a revoke', async (_name, count, key) => {
    const value = certificate({
      securityProfile: 3,
      activeCertificates: 1,
      device: { ...certificate().device, type: 'controller' },
    });
    show(value);
    const members = Array.from({ length: count }, (_, i) => ({
      stationId: `CS-${String(i)}`,
      securityProfile: 3,
    }));
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/local-controllers/sta_1'
          ? { members: [...members, { stationId: 'CS-PASSWORD', securityProfile: 2 }] }
          : value,
      ),
    );
    fireEvent.click(await button('revokeCertificate'));
    const dialog = await screen.findByRole('dialog');
    const line = await within(dialog).findByText(new RegExp(`${key}( |$)`));
    expect(line.textContent.includes('CS-1')).toBe(count === 2);
    expect(line.textContent.includes(String(count))).toBe(true);
    expect(line.textContent).not.toContain('CS-PASSWORD');
  });
});
