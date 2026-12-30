// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock, granted } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  toastMock: vi.fn(),
  granted: new Set<string>(['stations:write', 'settings.stationConfig:write']),
}));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { CONTROLLER_RELEASE_PLATFORMS } from '@evtivity/lib/local-controller-update';
import { LocalControllerSetupPanel } from '../LocalControllerSetupPanel';
import type { LocalControllerDetail } from '../local-controller-types';

beforeAll(() => {
  (CONTROLLER_RELEASE_PLATFORMS as string[]).push('linux-x64', 'linux-arm64');
});

function controller(overrides: Partial<LocalControllerDetail> = {}): LocalControllerDetail {
  return {
    id: 'sta_lc0000000001',
    stationId: 'LC-01',
    siteId: 'sit_000000000001',
    siteName: 'Depot',
    siteTimezone: 'Europe/Berlin',
    dnsName: 'lc01.site.example',
    securityProfile: 2,
    isOnline: true,
    lastHeartbeat: null,
    firmwareVersion: '0.1.0',
    versionCompatible: true,
    minimumVersion: '0.1.57',
    memberCount: 1,
    createdAt: '2026-12-15T00:00:00.000Z',
    lcUrl: 'wss://lc01.site.example:8443/ocpp',
    lcTlsPort: 8443,
    functions: 'Proxy',
    configuredFunctions: 'AuthorizationCache,LocalAuthorizationList',
    configuredCsoName: null,
    csoName: '',
    heldMessages: [],
    heldMessagesAt: null,
    otherCertificateEnabled: true,
    extension: 'evtivity',
    installKind: null,
    platform: null,
    packageVersion: null,
    stationTrustProblem: null,
    setupCodeExpiresAt: null,
    setupProblem: null,
    releaseVersion: '0.1.57',
    reportedAt: null,
    memberListCurrent: true,
    memberListAcceptedAt: null,
    delegatedPanelId: null,
    delegatedPanelName: null,
    certificateExpiresAt: null,
    operatorCaConfigured: false,
    autoSignHeld: false,
    members: [
      {
        id: 'sta_member00001',
        stationId: 'CS-01',
        isOnline: true,
        ocppProtocol: 'ocpp2.1',
        securityProfile: 2,
        circuitId: null,
      },
    ],
    certificateRequests: [{ id: 5, status: 'pending', createdAt: '2026-12-15T00:00:00.000Z' }],
    ...overrides,
  };
}

function setup(detail: LocalControllerDetail): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LocalControllerSetupPanel controller={detail} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  granted.clear();
  granted.add('stations:write');
  granted.add('settings.stationConfig:write');
});

const URL_ = '/v1/local-controllers/sta_lc0000000001/setup-code';
const CREATE = 'localControllers.setup.create';

describe('Local controller installation', () => {
  it('shows the code, the address and the Linux command once', async () => {
    apiMock.post.mockResolvedValue({
      code: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEEE',
      expiresAt: '2026-12-24T12:00:00.000Z',
    });
    setup(controller());
    fireEvent.click(screen.getByRole('button', { name: CREATE }));
    const confirm = await screen.findByRole('dialog');
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: CREATE }));
    const code = await screen.findByLabelText('localControllers.setup.code');
    expect(apiMock.post).toHaveBeenCalledWith(URL_, {});
    expect((code as HTMLInputElement).value).toBe('AAAAA-BBBBB-CCCCC-DDDDD-EEEEEE');
    const address = screen.getByLabelText<HTMLInputElement>('localControllers.setup.csmsAddress');
    expect(address.value).toMatch(/^http.*[^/]$/);
    const command = screen.getByLabelText<HTMLInputElement>('localControllers.setup.linuxCommand');
    expect(command.value).toContain(
      `/download/v0.1.57/install.sh | sudo sh -s -- --version 0.1.57 --csms ${address.value} --code AAAAA-`,
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.done' }));
    await waitFor(() => {
      expect(screen.queryByLabelText('localControllers.setup.code')).toBeNull();
    });
  });

  it('offers packages for the platforms the release has only', () => {
    setup(controller());
    const links = screen.getAllByRole('link').map((a) => a.getAttribute('href') ?? '');
    expect(links).toHaveLength(4);
    expect(
      links.every((href) => /\/v0\.1\.57\/evtivity-lc[_-]0\.1\.57.*\.(deb|rpm)$/.test(href)),
    ).toBe(true);
  });

  it('before a release has packages: the code for the setup page, no links and no command', async () => {
    const platforms = CONTROLLER_RELEASE_PLATFORMS as string[];
    const before = platforms.splice(0);
    try {
      apiMock.post.mockResolvedValue({ code: 'AAAAA', expiresAt: '2026-12-24T12:00:00.000Z' });
      setup(controller());
      expect(screen.queryAllByRole('link')).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: CREATE }));
      const confirm = await screen.findByRole('dialog');
      fireEvent.click(within(confirm).getByRole('button', { name: CREATE }));
      await screen.findByLabelText('localControllers.setup.code');
      expect(screen.getByText('localControllers.setup.openPage')).toBeTruthy();
      expect(screen.queryByLabelText('localControllers.setup.linuxCommand')).toBeNull();
    } finally {
      platforms.push(...before);
    }
  });

  it('says that an older controller has no setup page', () => {
    setup(controller({ firmwareVersion: '0.1.56' }));
    expect(screen.getByText('localControllers.setup.tooOld')).toBeTruthy();
    cleanup();
    setup(controller({ firmwareVersion: '0.1.57' }));
    expect(screen.queryByText('localControllers.setup.tooOld')).toBeNull();
  });

  it.each(['securityProfile', 'stationUrl', 'rootCa'] as const)(
    'says why there is no setup code: %s',
    (setupProblem) => {
      setup(controller({ setupProblem }));
      expect(screen.getByText(`localControllers.setup.problem.${setupProblem}`)).toBeTruthy();
      expect(screen.getByRole<HTMLButtonElement>('button', { name: CREATE }).disabled).toBe(true);
    },
  );

  it('says that the certificate of a controller on security profile 3 ends with the code', () => {
    const warning = 'localControllers.setup.certificateEnds';
    setup(controller({ securityProfile: 3 }));
    fireEvent.click(screen.getByRole('button', { name: CREATE }));
    expect(screen.getByText(warning)).toBeTruthy();
    cleanup();
    setup(controller());
    fireEvent.click(screen.getByRole('button', { name: CREATE }));
    expect(screen.queryByText(warning)).toBeNull();
    // What a new code does not solve after a theft.
    expect(screen.getByText('localControllers.setup.afterTheft')).toBeTruthy();
  });

  it('revokes an open code after a confirmation', async () => {
    apiMock.delete.mockResolvedValue({ success: true });
    setup(controller({ setupCodeExpiresAt: '2026-12-24T12:00:00.000Z' }));
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.setup.revoke' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'localControllers.setup.revoke' }));
    await waitFor(() => {
      expect(apiMock.delete).toHaveBeenCalledWith(URL_);
    });
  });

  it('hides the actions without the station configuration permission', () => {
    granted.delete('settings.stationConfig:write');
    setup(controller({ setupCodeExpiresAt: '2026-12-24T12:00:00.000Z' }));
    expect(screen.queryByRole('button')).toBeNull();
  });
});
