// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/components/saved-message', () => ({ useSavedToast: () => () => undefined }));

import { circuitSupplyLabel } from '../CircuitForm';

// The viewer may use the write controls these tests drive.
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({ permissions: ['loadManagement:write'] }),
}));

describe('circuitSupplyLabel', () => {
  it('shows one conductor phase as single phase at the phase to neutral voltage', () => {
    expect(circuitSupplyLabel(120, 1)).toEqual({ voltage: '120', threePhase: false });
    expect(circuitSupplyLabel(240, 1)).toEqual({ voltage: '240', threePhase: false });
  });

  it('shows two conductor phases as single phase at the line to line voltage', () => {
    expect(circuitSupplyLabel(120, 2)).toEqual({ voltage: '208', threePhase: false });
    expect(circuitSupplyLabel(230, 2)).toEqual({ voltage: '400', threePhase: false });
    expect(circuitSupplyLabel(277, 2)).toEqual({ voltage: '480', threePhase: false });
  });

  it('shows three conductor phases as three phase at both voltages', () => {
    expect(circuitSupplyLabel(120, 3)).toEqual({ voltage: '120/208', threePhase: true });
    expect(circuitSupplyLabel(230, 3)).toEqual({ voltage: '230/400', threePhase: true });
  });
});
