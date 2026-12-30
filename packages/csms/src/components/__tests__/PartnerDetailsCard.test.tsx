// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { patchMock, canWrite } = vi.hoisted(() => ({
  patchMock: vi.fn(),
  canWrite: { value: true },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { patch: patchMock },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => canWrite.value };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { ApiError } from '@/lib/api';
import { PartnerDetailsCard } from '../roaming/PartnerDetailsCard';

const URL_BEFORE = 'https://peer.example/ocpi/versions';

function renderCard(versionUrl: string | null = URL_BEFORE, more = {}): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PartnerDetailsCard
        partner={{
          id: 'opr_1',
          name: 'Peer',
          versionUrl,
          status: 'connected',
          hasRegistered: true,
          ...more,
        }}
      />
    </QueryClientProvider>,
  );
}

function edit(name: string, url: string): void {
  fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
  fireEvent.change(screen.getByLabelText('common.name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('roaming.partners.versionsUrl'), {
    target: { value: url },
  });
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
}

afterEach(() => {
  cleanup();
  patchMock.mockReset();
  canWrite.value = true;
});

describe('PartnerDetailsCard', () => {
  it('sends only what changed, trimmed, and closes the form', async () => {
    patchMock.mockResolvedValue({});
    renderCard();
    edit('  New Name ', URL_BEFORE);
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_1', { name: 'New Name' });
    });
    await waitFor(() => {
      expect(screen.queryByLabelText('common.name')).toBeNull();
    });
  });

  it.each([
    [' ', URL_BEFORE, 'validation.required'],
    ['Peer', '', 'validation.required'],
    ['Peer', 'peer.example', 'validation.invalidUrl'],
  ])('refuses name %j with versions URL %j', async (name, url, message) => {
    renderCard();
    edit(name, url);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(patchMock).not.toHaveBeenCalled();
  });

  it('lets a partner without a versions URL keep none', async () => {
    patchMock.mockResolvedValue({});
    renderCard(null);
    edit('Other', '');
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_1', { name: 'Other' });
    });
  });

  it('removes the versions URL of a partner that never registered', async () => {
    patchMock.mockResolvedValue({});
    renderCard(URL_BEFORE, { status: 'pending', hasRegistered: false });
    edit('Peer', ' ');
    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('/v1/ocpi/partners/opr_1', { versionUrl: null });
    });
  });

  it('says at the field why the URL of a partner that has just registered stays', async () => {
    patchMock.mockRejectedValue(
      new ApiError(400, {
        error: 'refused',
        code: 'PARTNER_VERSIONS_URL_REQUIRED',
        field: 'versionUrl',
      }),
    );
    renderCard(URL_BEFORE, { status: 'pending', hasRegistered: false });
    edit('Peer', '');
    await waitFor(() => {
      expect(screen.getByLabelText('roaming.partners.versionsUrl').ariaInvalid).toBe('true');
    });
    expect(screen.getAllByText('refused').length).toBeGreaterThan(0);
  });

  it.each([
    [{}, ['versionsUrlChangeHint', 'versionsUrlConnectedHint']],
    [{ status: 'suspended' }, ['versionsUrlChangeHint']],
    [{ status: 'pending', hasRegistered: false }, ['versionsUrlChangeHint', 'versionsUrlHubHint']],
    // Behind a hub: connected, and never registered with us.
    [
      { hasRegistered: false },
      ['versionsUrlChangeHint', 'versionsUrlConnectedHint', 'versionsUrlHubHint'],
    ],
  ])('says what a new versions URL means for a partner with %j', (more, hints) => {
    renderCard(URL_BEFORE, more);
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    expect(
      screen.getByText(hints.map((hint) => `roaming.partners.${hint}`).join(' ')),
    ).toBeTruthy();
  });

  it('keeps the form open with the reason of a refusal', async () => {
    patchMock.mockRejectedValue(new ApiError(400, { code: 'X', error: 'Private network' }));
    renderCard();
    edit('Peer', 'https://10.0.0.1/versions');
    expect(await screen.findByText('Private network')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('roaming.partners.versionsUrl').value).toBe(
      'https://10.0.0.1/versions',
    );
  });

  it('offers no Edit without roaming:write', () => {
    canWrite.value = false;
    renderCard();
    expect(screen.queryByRole('button', { name: 'common.edit' })).toBeNull();
    expect(screen.getByText(URL_BEFORE)).toBeTruthy();
  });
});
