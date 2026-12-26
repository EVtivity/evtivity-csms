// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { downloadMock, toastMock } = vi.hoisted(() => ({
  downloadMock: vi.fn(),
  toastMock: vi.fn(),
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/csv-download', () => ({ downloadApiFile: downloadMock }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { SessionExportButton } from '../session-export-button';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function exportWith(headers: Record<string, string>): Promise<void> {
  downloadMock.mockResolvedValue(new Headers(headers));
  render(
    <SessionExportButton
      path="/v1/sessions/export"
      params={new URLSearchParams()}
      fileName="sessions.csv"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'sites.exportCsv' }));
  await waitFor(() => {
    expect(downloadMock).toHaveBeenCalled();
  });
  await Promise.resolve();
}

describe('SessionExportButton', () => {
  it('names the limits beside the button and stays quiet when nothing was cut', async () => {
    await exportWith({});
    expect(screen.getByRole('img', { name: 'sessions.exportHelp' })).toBeTruthy();
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('says which limits cut the file', async () => {
    await exportWith({ 'X-Export-Limited': 'days,rows' });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: 'sessions.exportLimited',
        description: 'sessions.exportLimitedDays sessions.exportLimitedRows',
        variant: 'warning',
      });
    });
  });
});
