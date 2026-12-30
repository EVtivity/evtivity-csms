// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Register Local Controller form tells the operator which controller mode gets every feature.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/components/site-combobox', () => ({
  SiteCombobox: ({ onChange }: { onChange: (id: string) => void }) => (
    <button
      type="button"
      onClick={() => {
        onChange('sit_1');
      }}
    >
      pick site
    </button>
  ),
}));
const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));
vi.mock('@/components/create-button', () => ({
  CreateButton: ({ label }: { label: string }) => <button type="submit">{label}</button>,
}));
const flags = vi.hoisted(() => ({ localControllerEnabled: true }));
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({ flags, isLoading: false, isLoaded: true }),
}));
vi.mock('@/components/saved-message', () => ({ useCreatedToast: () => vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: vi.fn(), post: postMock } };
});

import { ApiError } from '@/lib/api';
import { LocalControllerNew } from '../LocalControllerNew';

afterEach(cleanup);

function renderPage(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <LocalControllerNew />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LocalControllerNew', () => {
  it('says that the feature is off instead of a form that cannot save', () => {
    flags.localControllerEnabled = false;
    renderPage();
    flags.localControllerEnabled = true;
    expect(screen.getByText(/localControllers\.featureOff/)).toBeTruthy();
    expect(screen.queryByText('localControllers.new.modeHelp')).toBeNull();
  });

  it.each([
    [
      'a public suffix',
      400,
      'LOCAL_CONTROLLER_DNS_NAME_INVALID',
      'dnsName',
      'localControllers.fields.dnsName',
    ],
    [
      'a taken DNS name',
      409,
      'LOCAL_CONTROLLER_DNS_NAME_TAKEN',
      'dnsName',
      'localControllers.fields.dnsName',
    ],
    ['a taken identity', 409, 'STATION_ID_EXISTS', 'stationId', 'localControllers.fields.identity'],
  ])('shows the refusal of %s at its field', async (_name, status, code, field, label) => {
    postMock.mockRejectedValueOnce(new ApiError(status, { error: 'Refused', code, field }));
    renderPage();
    const type = (name: string, value: string): void => {
      fireEvent.change(screen.getByLabelText(name), { target: { value } });
    };
    type('localControllers.fields.identity', 'LC-1');
    type('localControllers.fields.dnsName', 'co.uk');
    type('localControllers.fields.password', 'qa-password-1234');
    fireEvent.click(screen.getByText('pick site'));
    fireEvent.click(screen.getByRole('button', { name: 'localControllers.new.submit' }));
    await waitFor(() => {
      expect(screen.getByLabelText(label).getAttribute('aria-invalid')).toBe('true');
    });
    // The refusal belongs to the value: a changed one can be sent.
    type(label, 'lc-2.example.com');
    expect(screen.getByLabelText(label).getAttribute('aria-invalid')).not.toBe('true');
  });

  it('shows the controller mode help on the form', () => {
    renderPage();
    expect(screen.getByText('localControllers.new.modeHelp')).toBeTruthy();
  });
});
