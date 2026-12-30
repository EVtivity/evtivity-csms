// Copyright (c) 2024-2027 EVtivity. All rights reserved.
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

import { ApiError } from '@/lib/api';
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
  it.each(['refused', 'missing', 'too_many'] as const)(
    'says why chargers with a certificate may be out: %s',
    (reason) => {
      setup(controller({ stationTrustProblem: { reason, chargers: 2 } }));
      expect(screen.getByText(new RegExp(`trustProblem\\.${reason}`))).toBeTruthy();
      cleanup();
      setup(controller());
      expect(screen.queryByText(/trustProblem/)).toBeNull();
    },
  );

  it('advises an update only while the version is too old, when the list was refused', () => {
    const stationTrustProblem = { reason: 'refused' as const, chargers: 2 };
    setup(controller({ stationTrustProblem, versionCompatible: false }));
    expect(screen.getByText(/trustProblem\.refused(?!UpToDate)/)).toBeTruthy();
    cleanup();
    setup(controller({ stationTrustProblem, versionCompatible: true }));
    expect(screen.getByText(/trustProblem\.refusedUpToDate/)).toBeTruthy();
  });

  it('shows the package version beside the running one', () => {
    setup(controller({ packageVersion: '0.1.56' }));
    // The updater and the release keys are of the package.
    expect(screen.getByText('0.1.56')).toBeTruthy();
  });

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

  async function openSign(): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.certificate.sign' }));
    return screen.findByRole('dialog');
  }
  const signIn = (dialog: HTMLElement): void => {
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'localControllers.certificate.sign' }),
    );
  };
  const chainOf = (dialog: HTMLElement): HTMLTextAreaElement =>
    within(dialog).getByLabelText('localControllers.certificate.chain');

  it('says that the chain is missing instead of doing nothing', async () => {
    setup(controller());
    const dialog = await openSign();
    expect(within(dialog).queryByText('validation.required')).toBeNull();
    signIn(dialog);
    expect(await within(dialog).findByText('validation.required')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('opens empty again after Cancel', async () => {
    setup(controller());
    const dialog = await openSign();
    signIn(dialog);
    fireEvent.change(chainOf(dialog), { target: { value: 'CHAIN' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const again = await openSign();
    expect(chainOf(again).value).toBe('');
    expect(within(again).queryByText('validation.required')).toBeNull();
  });

  it('shows the refusal of the chain at its field until the chain changes', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(400, {
        error: 'The certificate names another host',
        code: 'VALIDATION_ERROR',
        field: 'certificateChain',
      }),
    );
    setup(controller());
    const dialog = await openSign();
    fireEvent.change(chainOf(dialog), { target: { value: 'CHAIN' } });
    signIn(dialog);
    await waitFor(() => {
      expect(chainOf(dialog).getAttribute('aria-invalid')).toBe('true');
    });
    fireEvent.change(chainOf(dialog), { target: { value: 'OTHER' } });
    await waitFor(() => {
      expect(chainOf(dialog).getAttribute('aria-invalid')).not.toBe('true');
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
        // The API applies the difference, so a function a delegation adds stays.
        base: { functions: ['AuthorizationCache', 'LocalAuthorizationList'] },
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
    const message = await within(dialog).findByText('localControllers.functions.proxyAlone');
    const list = within(dialog).getByRole('group', { name: 'localControllers.functions.title' });
    expect(list.getAttribute('aria-describedby')).toBe(message.id);
    // Nothing chosen is another reason.
    for (const name of ['AuthorizationCache', 'LocalAuthorizationList', 'Proxy']) {
      fireEvent.click(within(dialog).getByLabelText(`localControllers.functions.names.${name}`));
    }
    expect(within(dialog).getByText('localControllers.functions.invalid')).toBeTruthy();
    expect(apiMock.put).not.toHaveBeenCalled();
  });
});

describe('Local controller station certificate organization', () => {
  it('shows no check while nothing is set and the controller reports none', () => {
    setup(controller());
    expect(screen.getByText('localControllers.csoName.title')).toBeTruthy();
    expect(screen.getAllByText('localControllers.csoName.none')).toHaveLength(2);
    expect(screen.queryByText('localControllers.csoName.notConfirmed')).toBeNull();
    expect(screen.queryByText('localControllers.csoName.differs')).toBeNull();
  });

  it('warns that a value the controller has not reported is not checked', () => {
    setup(controller({ configuredCsoName: 'Example CPO', csoName: null }));
    expect(screen.getByText('Example CPO')).toBeTruthy();
    expect(screen.getByText('localControllers.csoName.notReported')).toBeTruthy();
    expect(screen.getByText('localControllers.csoName.notConfirmed')).toBeTruthy();
  });

  it('warns while the controller reports another value, and not when it reports the set one', () => {
    setup(controller({ configuredCsoName: 'Example CPO', csoName: '' }));
    expect(screen.getByText('localControllers.csoName.differs')).toBeTruthy();
    cleanup();
    setup(controller({ configuredCsoName: 'Example CPO', csoName: 'Example CPO' }));
    expect(screen.queryByText('localControllers.csoName.differs')).toBeNull();
    expect(screen.queryByText('localControllers.csoName.notConfirmed')).toBeNull();
  });

  it('saves the trimmed organization and reports the delivery', async () => {
    apiMock.put.mockResolvedValue({ csoName: 'Example CPO', delivery: 'rejected' });
    setup(controller());
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.csoName.edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('localControllers.csoName.label'), {
      target: { value: '  Example CPO ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(
        '/v1/local-controllers/sta_lc0000000001/station-certificate-organization',
        { csoName: 'Example CPO', base: { csoName: '' } },
      );
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'localControllers.csoName.rejected',
          variant: 'destructive',
        }),
      );
    });
  });

  it('keeps the typed text and replaces the value of another person only with a second save', async () => {
    apiMock.put
      .mockRejectedValueOnce(
        new ApiError(409, {
          error: 'Another person changed the organization meanwhile',
          code: 'LOCAL_CONTROLLER_ORGANIZATION_CHANGED',
          details: { csoName: 'Other CPO' },
        }),
      )
      .mockResolvedValueOnce({ csoName: 'Example CPO', delivery: null });
    setup(controller({ configuredCsoName: 'First CPO' }));
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.csoName.edit' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText<HTMLInputElement>('localControllers.csoName.label');
    fireEvent.change(field, { target: { value: 'Example CPO' } });
    const save = within(dialog).getByRole('button', { name: 'common.save' });
    fireEvent.click(save);
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(field.value).toBe('Example CPO');
    fireEvent.click(save);
    await waitFor(() => {
      expect(apiMock.put.mock.calls.map(([, body]) => body as unknown)).toEqual([
        { csoName: 'Example CPO', base: { csoName: 'First CPO' } },
        { csoName: 'Example CPO', base: { csoName: 'Other CPO' } },
      ]);
    });
  });

  it('refuses characters outside printable ASCII before sending', async () => {
    setup(controller());
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.csoName.edit' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('localControllers.csoName.label'), {
      target: { value: 'Caf\u00e9' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    expect(await within(dialog).findByText('localControllers.csoName.invalid')).toBeTruthy();
    expect(apiMock.put).not.toHaveBeenCalled();
  });

  it('hides Edit without settings.stationConfig:write or stations:write', () => {
    for (const missing of ['settings.stationConfig:write', 'stations:write']) {
      granted.clear();
      for (const p of ALL_GRANTED) if (p !== missing) granted.add(p);
      setup(controller());
      expect(screen.queryByRole('button', { name: 'localControllers.csoName.edit' })).toBeNull();
      cleanup();
    }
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

describe('Local controller extension (standard members)', () => {
  it('names the extension state, unknown included', () => {
    setup(controller());
    expect(screen.getByText('localControllers.extension.evtivity')).toBeTruthy();
    cleanup();
    setup(controller({ extension: null }));
    expect(screen.getByText('localControllers.extension.unknown')).toBeTruthy();
  });

  it('shows the member list state and Send Again for an EVtivity controller', () => {
    setup(controller());
    expect(screen.getByText('localControllers.memberList.current')).toBeTruthy();
    expect(screen.getByText('localControllers.memberList.send')).toBeTruthy();
    expect(screen.queryByText('localControllers.memberList.notApplicable')).toBeNull();
  });

  it('explains that a standard controller keeps its own list and offers no Send Again', () => {
    setup(controller({ extension: 'standard' }));
    expect(screen.getByText('localControllers.extension.standard')).toBeTruthy();
    expect(screen.getByText('localControllers.memberList.notApplicable')).toBeTruthy();
    expect(screen.queryByText('localControllers.memberList.description')).toBeNull();
    expect(screen.queryByText('localControllers.memberList.current')).toBeNull();
    expect(screen.queryByText('localControllers.memberList.send')).toBeNull();
  });
});

describe('Local controller security profile', () => {
  it.each([2, 3] as const)('names profile %i as the registration form does', (securityProfile) => {
    setup(controller({ securityProfile }));
    expect(screen.getByText(`localControllers.new.profile${String(securityProfile)}`)).toBeTruthy();
  });
});

describe('Local controller version', () => {
  it('says which version it needs', () => {
    setup(controller({ versionCompatible: false }));
    expect(screen.getByText('localControllers.detail.updateVersion')).toBeTruthy();
    cleanup();
    setup(controller());
    expect(screen.queryByText('localControllers.detail.updateVersion')).toBeNull();
  });
});

describe('chargers that do not report their highest stack level', () => {
  it('are named with a link, and only those', () => {
    const [member] = controller().members;
    if (member == null) throw new Error('no member');
    setup(
      controller({
        members: [
          { ...member, stackLevelUnknown: true },
          { ...member, id: 'sta_member00002', stationId: 'CS-02', stackLevelUnknown: false },
        ],
      }),
    );
    const text = screen.getByTestId('lc-stack-level').textContent;
    expect(text).toContain('localControllers.stackLevelUnknown');
    expect(text).toContain('CS-01');
    expect(text).not.toContain('CS-02');
    cleanup();
    setup(controller());
    expect(screen.queryByTestId('lc-stack-level')).toBeNull();
  });
});
