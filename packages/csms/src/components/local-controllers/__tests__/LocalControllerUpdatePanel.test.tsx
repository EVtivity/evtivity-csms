// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock, granted } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  toastMock: vi.fn(),
  granted: new Set<string>(['stations:write', 'settings.firmware:write']),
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

import { LocalControllerUpdatePanel } from '../LocalControllerUpdatePanel';
import type { LocalControllerDetail } from '../local-controller-types';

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
        <LocalControllerUpdatePanel controller={detail} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  granted.clear();
  granted.add('stations:write');
  granted.add('settings.firmware:write');
});

const IMAGE = `ghcr.io/evtivity/evtivity-local-controller@sha256:${'c'.repeat(64)}`;
const URL_ = '/v1/local-controllers/sta_lc0000000001/firmware-update';

function fill(dialog: HTMLElement, values: Record<string, string>): void {
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
  }
}

async function openDialog(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('button', { name: 'localControllers.update.action' }));
  return screen.findByRole('dialog');
}

describe('Local controller software update', () => {
  it('shows the running version', () => {
    setup(controller());
    expect(screen.getByText('0.1.0')).toBeTruthy();
  });

  it('refuses an image that is not named by digest and sends nothing', async () => {
    setup(controller());
    const dialog = await openDialog();
    fill(dialog, {
      'localControllers.update.imageReference': 'ghcr.io/evtivity/evtivity-local-controller:v1',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'localControllers.update.action' }));
    expect(await within(dialog).findByText('localControllers.update.invalidImage')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('sends only the image and the force choice, with no signing fields', async () => {
    apiMock.post.mockResolvedValue({ delivery: 'accepted', requestId: 9 });
    setup(controller());
    const dialog = await openDialog();
    expect(
      within(dialog).queryByLabelText('localControllers.update.signingCertificate'),
    ).toBeNull();
    expect(within(dialog).queryByLabelText('localControllers.update.signature')).toBeNull();
    fill(dialog, {
      'localControllers.update.imageReference': ` ${IMAGE} `,
    });
    fireEvent.click(within(dialog).getByLabelText('localControllers.update.installWhileCharging'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'localControllers.update.action' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(URL_, {
        imageReference: IMAGE,
        installWhileCharging: true,
      });
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'localControllers.update.accepted', variant: 'success' }),
      );
    });
  });

  it('takes a release version for a controller installed from a package', async () => {
    apiMock.post.mockResolvedValue({ delivery: 'accepted', requestId: 9 });
    setup(controller({ installKind: 'native', platform: 'linux-x64' }));
    const dialog = await openDialog();
    const field = within(dialog).getByLabelText('localControllers.update.releaseVersion');
    expect((field as HTMLInputElement).value).toBe('0.1.57');
    fill(dialog, { 'localControllers.update.releaseVersion': 'latest' });
    const send = within(dialog).getByRole('button', { name: 'localControllers.update.action' });
    fireEvent.click(send);
    expect(await within(dialog).findByText('localControllers.update.invalidRelease')).toBeTruthy();
    fill(dialog, { 'localControllers.update.releaseVersion': '0.1.57-beta.3' });
    fireEvent.click(send);
    expect(await within(dialog).findByText('localControllers.update.withoutPackages')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
    fill(dialog, { 'localControllers.update.releaseVersion': '0.1.58' });
    fireEvent.click(send);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(URL_, {
        releaseVersion: '0.1.58',
        installWhileCharging: false,
      });
    });
  });

  it.each(['win-x64', 'win-arm64', 'darwin-arm64', null])(
    'says to install the package on the computer of a controller on %s',
    (platform) => {
      setup(controller({ installKind: 'native', platform }));
      expect(screen.getByText('localControllers.update.descriptionOnHost')).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
    },
  );

  it('hides the action without the firmware permission', () => {
    granted.delete('settings.firmware:write');
    setup(controller());
    expect(screen.queryByRole('button', { name: 'localControllers.update.action' })).toBeNull();
  });
});
