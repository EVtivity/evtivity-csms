// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

import { StationOnlineBadge } from '../StationOnlineBadge';

describe('StationOnlineBadge', () => {
  it.each([
    [true, false, 'status.online'],
    [true, true, 'status.online'],
    [false, false, 'status.offline'],
    [false, true, 'status.offlineViaLocalController'],
  ])('online %s, via a local controller %s: %s', (isOnline, viaLocalController, key) => {
    const { container } = render(
      <StationOnlineBadge isOnline={isOnline} viaLocalController={viaLocalController} />,
    );
    expect(container.textContent).toBe(key);
  });

  it('reads plain Offline without the via flag', () => {
    const { container } = render(<StationOnlineBadge isOnline={false} />);
    expect(container.textContent).toBe('status.offline');
  });
});
