// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, toastMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  toastMock: vi.fn(),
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
const ALL_GRANTED = [
  'stations:write',
  'settings.stationConfig:write',
  'certificates:write',
  'sites:read',
];
const granted = vi.hoisted(() => new Set<string>());
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { LocalControllerDetailsTab } from '../LocalControllerDetailsTab';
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
    compatibleRange: '>=0.0.0 <0.2.0',
    memberCount: 1,
    createdAt: '2026-12-15T00:00:00.000Z',
    lcUrl: 'wss://lc01.site.example:8443/ocpp',
    lcTlsPort: 8443,
    functions: 'Proxy',
    configuredFunctions: 'AuthorizationCache,LocalAuthorizationList',
    heldMessages: [],
    heldMessagesAt: null,
    otherCertificateEnabled: true,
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
        <LocalControllerDetailsTab controller={detail} onDeleted={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const SIGN_URL = '/v1/local-controllers/sta_lc0000000001/certificate-requests/5/sign';

beforeEach(() => {
  granted.clear();
  for (const perm of ALL_GRANTED) granted.add(perm);
});

describe('Local controller server certificate', () => {
  it('without a CA asks for the signed chain and sends it', async () => {
    apiMock.post.mockResolvedValue({ success: true });
    setup(controller());
    expect(
      screen.queryByRole('button', { name: 'localControllers.certificate.installCa.action' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.certificate.sign' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('localControllers.certificate.chain'), {
      target: { value: 'CHAIN' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'localControllers.certificate.sign' }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(SIGN_URL, { certificateChain: 'CHAIN' });
    });
  });

  it('with a CA signs the request without a chain', async () => {
    apiMock.post.mockResolvedValue({ success: true });
    setup(controller({ operatorCaConfigured: true }));
    expect(screen.getByText('localControllers.certificate.descriptionAutomatic')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.certificate.sign' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText('localControllers.certificate.chain')).toBeNull();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'localControllers.certificate.sign' }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(SIGN_URL, {});
    });
  });

  it('asks the controller for a new certificate after a confirmation', async () => {
    apiMock.post.mockResolvedValue({ delivery: 'accepted' });
    setup(controller());
    fireEvent.click(
      screen.getByRole('button', { name: 'localControllers.certificate.replace.action' }),
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'localControllers.certificate.replace.action' }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/local-controllers/sta_lc0000000001/certificate/replace',
        {},
      );
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'localControllers.certificate.replace.accepted' }),
      );
    });
  });

  it('installs the CA on the members once a CA exists', async () => {
    apiMock.post.mockResolvedValue({ accepted: 1, rejected: 0, unreachable: 0 });
    setup(controller({ operatorCaConfigured: true }));
    fireEvent.click(
      screen.getByRole('button', { name: 'localControllers.certificate.installCa.action' }),
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'localControllers.certificate.installCa.action' }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/local-controllers/sta_lc0000000001/members/install-ca',
        {},
      );
    });
  });

  it('says the next request waits for a manual signature after a DNS name change', () => {
    setup(controller({ operatorCaConfigured: true, autoSignHeld: true }));
    expect(screen.getByText('localControllers.certificate.heldAfterRename')).toBeTruthy();
  });

  it('shows no hold note while signing is automatic', () => {
    setup(controller({ operatorCaConfigured: true }));
    expect(screen.queryByText('localControllers.certificate.heldAfterRename')).toBeNull();
  });
});

describe('Local controller functions', () => {
  it('shows the set and reported functions and warns while they differ', () => {
    setup(controller());
    expect(
      screen.getByText(
        'localControllers.functions.names.AuthorizationCache, localControllers.functions.names.LocalAuthorizationList',
      ),
    ).toBeTruthy();
    expect(screen.getByText('localControllers.functions.names.Proxy')).toBeTruthy();
    expect(screen.getByText('localControllers.functions.differs')).toBeTruthy();
  });

  it('shows no warning when the controller reports the set functions in another order', () => {
    setup(controller({ functions: 'LocalAuthorizationList,AuthorizationCache' }));
    expect(screen.queryByText('localControllers.functions.differs')).toBeNull();
  });

  it('saves the chosen functions', async () => {
    apiMock.put.mockResolvedValue({ functions: 'AuthorizationCache', delivery: 'accepted' });
    setup(controller());
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.functions.edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByLabelText('localControllers.functions.names.LocalAuthorizationList'),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/local-controllers/sta_lc0000000001/functions', {
        functions: ['AuthorizationCache'],
      });
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'localControllers.functions.accepted' }),
      );
    });
  });

  it('hides the editor and the controller commands without settings.stationConfig:write (AZ-L1)', () => {
    granted.delete('settings.stationConfig:write');
    setup(
      controller({
        heldMessages: [{ stationId: 'CS-1', count: 1, oldestAt: '2026-12-15T10:00:00Z' }],
      }),
    );
    expect(screen.queryByRole('button', { name: 'localControllers.functions.edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'localControllers.memberList.send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'localControllers.held.retry' })).toBeNull();
  });

  it('refuses Proxy combined with another function before sending', async () => {
    setup(controller());
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.functions.edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('localControllers.functions.names.Proxy'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    expect(await within(dialog).findByText('localControllers.functions.invalid')).toBeTruthy();
    expect(apiMock.put).not.toHaveBeenCalled();
  });
});

describe('Local controller held messages', () => {
  it('shows nothing while the controller holds no message', () => {
    setup(controller());
    expect(screen.queryByTestId('lc-held-messages')).toBeNull();
  });

  it('lists the held messages per member and retries them after a confirmation', async () => {
    apiMock.post.mockResolvedValue({ delivery: 'accepted', released: 3 });
    setup(
      controller({
        heldMessages: [
          { stationId: 'CS-01', count: 2, oldestAt: '2026-12-15T01:00:00.000Z' },
          { stationId: 'CS-GONE', count: 1, oldestAt: '2026-12-15T02:00:00.000Z' },
        ],
      }),
    );
    const alert = screen.getByTestId('lc-held-messages');
    expect(within(alert).getByText('localControllers.held.title')).toBeTruthy();
    expect(within(alert).getAllByText('localControllers.held.entry')).toHaveLength(2);
    expect(within(alert).getByText('localControllers.held.notMember')).toBeTruthy();
    fireEvent.click(within(alert).getByRole('button', { name: 'localControllers.held.retry' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'localControllers.held.retry' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith(
        '/v1/local-controllers/sta_lc0000000001/held-messages/retry',
        {},
      );
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'localControllers.held.accepted', variant: 'success' }),
      );
    });
  });
});
