// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { get, post, may } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  may: { change: true },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key} ${Object.values(values).join(' ')}`,
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get, post },
}));
vi.mock('@/lib/write-access', () => ({ useWriteAllowed: () => may.change }));

import { LostChargersNotice } from '../LostChargersNotice';

function show(lost: number, elsewhere = 0, change = true) {
  get.mockResolvedValue({ lost, elsewhere });
  may.change = change;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LostChargersNotice />
    </QueryClientProvider>,
  );
}
const GO_ON = { name: 'chargerCertificates.batch.continueAnyway' };
afterEach(cleanup);

describe('LostChargersNotice', () => {
  it('goes on without as many chargers as its dialog names', async () => {
    post.mockResolvedValue({ excused: 2 });
    show(2);
    await screen.findByText('chargerCertificates.lost.title 2');
    fireEvent.click(screen.getByRole('button', GO_ON));
    expect(post).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    within(dialog).getByText('chargerCertificates.batch.continueTitle 2');
    fireEvent.click(within(dialog).getByRole('button', GO_ON));
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith('/v1/certificates/continue-without-lost', {
        lost: 2,
      });
    });
  });

  it('says nothing without one, and has no button for somebody who may not change it', async () => {
    const { container } = show(0);
    await waitFor(() => {
      expect(get).toHaveBeenCalled();
    });
    expect(container.textContent).toBe('');
    cleanup();
    show(1, 0, false);
    await screen.findByText('chargerCertificates.lost.title 1');
    expect(screen.queryByRole('button', GO_ON)).toBeNull();
  });

  it('says that a charger at another site holds everything back, without its name', async () => {
    show(0, 1);
    await screen.findByText('chargerCertificates.batch.stoppedTitleHidden');
    screen.getByText(/lost\.elsewhere/);
    expect(screen.queryByRole('button', GO_ON)).toBeNull();
  });
});
