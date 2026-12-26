// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const { putMock } = vi.hoisted(() => ({ putMock: vi.fn() }));
vi.mock('@/lib/api', () => ({
  api: { put: putMock },
  ApiError: class ApiError extends Error {},
  getApiErrorCode: () => null,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: () => true,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { CompanyPictureField } from '../CompanyPictureField';

let drawable = true;
beforeEach(() => {
  drawable = true;
  putMock.mockResolvedValue({});
  vi.stubGlobal(
    'Image',
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          if (drawable) this.onload?.();
          else this.onerror?.();
        });
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  putMock.mockReset();
});

function renderField(props: Partial<React.ComponentProps<typeof CompanyPictureField>> = {}): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CompanyPictureField
        settingKey="company.logo"
        id="logo"
        label="Logo"
        help="Help"
        uploadLabel="Upload"
        canReset
        canWrite
        onSaved={vi.fn()}
        {...props}
      >
        <span>preview</span>
      </CompanyPictureField>
    </QueryClientProvider>,
  );
}
function choose(file: File): void {
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
    target: { files: [file] },
  });
}

describe('CompanyPictureField', () => {
  it('saves a picture the browser can draw', async () => {
    renderField();
    choose(new File(['png'], 'logo.png', { type: 'image/png' }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/settings/company.logo', {
        value: 'data:image/png;base64,cG5n',
      });
    });
  });

  it('says so and saves nothing for a renamed file or one that is too large', async () => {
    drawable = false;
    renderField();
    choose(new File(['<html>'], 'logo.png', { type: 'image/png' }));
    expect(await screen.findByText('settings.invalidImage')).toBeTruthy();
    choose(new File([new Uint8Array(512 * 1024 + 1)], 'big.png', { type: 'image/png' }));
    expect(await screen.findByText('settings.pdfLogoTooLarge')).toBeTruthy();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('goes back to the default', async () => {
    renderField();
    fireEvent.click(screen.getByRole('button', { name: 'settings.pdfLogoReset' }));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledWith('/v1/settings/company.logo', { value: '' });
    });
  });

  it('shows no upload and no reset to a reader', () => {
    renderField({ canWrite: false });
    expect(screen.queryByRole('button')).toBeNull();
  });
});
