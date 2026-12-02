// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

import { CircuitFacts } from '../CircuitFacts';
import type { DetailCircuit } from '../infrastructure-detail-tree';

function circuit(totalConnectedKw: number): DetailCircuit {
  return {
    id: 'cir_1',
    name: 'Garage Circuit',
    breakerRatingAmps: 115,
    maxContinuousKw: 79.35,
    totalConnectedKw,
    currentDrawKw: 0,
    availableKw: 79.35,
    stations: [],
  } as unknown as DetailCircuit;
}

describe('CircuitFacts', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows the Oversubscribed badge with a space before the ratio when connected power passes the capacity', () => {
    render(<CircuitFacts circuit={circuit(176.64)} panel={null} />);
    expect(screen.getByTestId('circuit-oversubscribed').textContent).toBe(
      'loadManagement.oversubscribed 2.23x',
    );
  });

  it('shows no Oversubscribed badge while the connected power fits the capacity', () => {
    render(<CircuitFacts circuit={circuit(44)} panel={null} />);
    expect(screen.queryByTestId('circuit-oversubscribed')).toBeNull();
  });
});
