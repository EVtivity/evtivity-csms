// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key} ${JSON.stringify(values)}`,
    i18n: { language: 'en' },
  }),
}));
const { putMock } = vi.hoisted(() => ({ putMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { put: putMock },
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { NumberSettingForm } from '../NumberSettingField';

afterEach(() => {
  cleanup();
  putMock.mockReset();
});

function renderForm(settingKey: string, stored: unknown): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NumberSettingForm
        settings={{ [settingKey]: stored }}
        canWrite
        settingKey={settingKey}
        id="field"
        label="Field"
      />
    </QueryClientProvider>,
  );
}

function save(value: string): void {
  fireEvent.change(screen.getByLabelText('Field'), { target: { value } });
  fireEvent.submit(document.querySelector('form') as HTMLFormElement);
}

describe('NumberSettingForm', () => {
  it.each([
    ['', 'validation.required'],
    ['0.5', 'validation.wholeNumberRange {"min":"0","max":"8,760"}'],
    ['-5', 'validation.wholeNumberRange {"min":"0","max":"8,760"}'],
    ['9000', 'validation.wholeNumberRange {"min":"0","max":"8,760"}'],
  ])('refuses "%s" at the field and sends nothing', async (typed, error) => {
    renderForm('session.staleTimeoutHours', 24);
    save(typed);
    expect(await screen.findByText(error)).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('saved-message')).toBeNull();
  });

  it('stores 0 only when it was typed', async () => {
    putMock.mockResolvedValue({});
    renderForm('session.staleTimeoutHours', 24);
    save('0');
    expect(await screen.findByTestId('saved-message')).toBeTruthy();
    expect(putMock).toHaveBeenCalledWith('/v1/settings/session.staleTimeoutHours', { value: 0 });
  });

  it('drops the saved message as soon as the value changes', async () => {
    putMock.mockResolvedValue({});
    renderForm('session.staleTimeoutHours', 24);
    save('12');
    expect(await screen.findByTestId('saved-message')).toBeTruthy();
    save('9000');
    expect(screen.queryByTestId('saved-message')).toBeNull();
    expect(putMock).toHaveBeenCalledTimes(1);
  });
});
