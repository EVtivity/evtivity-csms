// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { ApiError } from '@/lib/api';
import { FileViewerDialog } from '../FileViewerDialog';
import type { ViewerFile } from '../FileViewerDialog';

const FILES: ViewerFile[] = [
  { id: 1, fileName: 'plug.png', fileSize: 10, contentType: 'image/png' },
];

afterEach(cleanup);

describe('FileViewerDialog', () => {
  it('shows why a file cannot be read, and reads it again with Retry', async () => {
    const getDownloadUrl = vi
      .fn<(file: ViewerFile) => Promise<string>>()
      .mockRejectedValueOnce(new ApiError(404, { code: 'X', error: 'The file is gone' }))
      .mockResolvedValue('https://files.example/plug.png');
    render(
      <FileViewerDialog
        files={FILES}
        currentIndex={0}
        onClose={vi.fn()}
        onNavigate={vi.fn()}
        getDownloadUrl={getDownloadUrl}
      />,
    );
    expect(await screen.findByText('The file is gone')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    const image = await screen.findByRole('img', { name: 'plug.png' });
    expect(image.getAttribute('src')).toBe('https://files.example/plug.png');

    // The link was given, the file behind it does not load.
    fireEvent.error(image);
    expect(await screen.findByText('supportCases.downloadFailed')).toBeTruthy();
  });
});
