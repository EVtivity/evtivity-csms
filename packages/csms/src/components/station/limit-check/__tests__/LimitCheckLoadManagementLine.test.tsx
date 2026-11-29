// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const { permission } = vi.hoisted(() => ({ permission: { held: [] as string[] } }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
  }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (perm: string) => permission.held.includes(perm),
}));

import { LimitCheckLoadManagementLine } from '../LimitCheckLoadManagementLine';
import type { LimitMethodStatusView } from '../limit-check-types';

function status(overrides: Partial<LimitMethodStatusView> = {}): LimitMethodStatusView {
  return {
    status: 'not_confirmed',
    method: null,
    checkId: null,
    appliedAt: null,
    appliedBy: null,
    followState: null,
    runningCheckId: null,
    pendingClears: 0,
    loadManagement: {
      enabled: true,
      onCircuit: true,
      siteId: 'sit_1',
      siteName: 'Depot',
      circuitName: 'C1',
    },
    ...overrides,
  };
}

function renderLine(view: LimitMethodStatusView): void {
  render(
    <MemoryRouter>
      <LimitCheckLoadManagementLine stationId="sta_1" status={view} timezone="UTC" />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  permission.held = [];
});

describe('LimitCheckLoadManagementLine', () => {
  it('shows the circuit, the site and the link with loadManagement:read', () => {
    permission.held = ['loadManagement:read'];
    renderLine(
      status({ status: 'confirmed', method: 'station_max', appliedAt: '2026-11-27T10:00:00.000Z' }),
    );
    expect(screen.getByText('limitCheck.lm.on')).toBeTruthy();
    expect(screen.getByTestId('limit-check-circuit').textContent).toContain('"circuit":"C1"');
    expect(screen.getByTestId('limit-check-open-load-management').getAttribute('href')).toBe(
      '/sites/sit_1?tab=load-management&station=sta_1',
    );
    expect(screen.getByText('limitCheck.methods.station_max')).toBeTruthy();
    expect(screen.getByText('limitCheck.methodStatuses.confirmed')).toBeTruthy();
    expect(screen.getByText(/limitCheck\.lm\.confirmedAt/)).toBeTruthy();
    expect(screen.queryByTestId('limit-check-lm-state')).toBeNull();
  });

  it('hides the circuit and the link without loadManagement:read, keeps the method', () => {
    renderLine(
      status({
        loadManagement: {
          ...status().loadManagement,
          siteId: null,
          siteName: null,
          circuitName: null,
        },
      }),
    );
    expect(screen.queryByTestId('limit-check-circuit')).toBeNull();
    expect(screen.queryByTestId('limit-check-open-load-management')).toBeNull();
    expect(screen.getByText('limitCheck.lm.defaultMethod')).toBeTruthy();
    expect(screen.getByText('limitCheck.methodStatuses.not_confirmed')).toBeTruthy();
  });

  it('says when the station is on no circuit', () => {
    permission.held = ['loadManagement:read'];
    renderLine(
      status({
        loadManagement: { ...status().loadManagement, onCircuit: false, circuitName: null },
      }),
    );
    expect(screen.getByTestId('limit-check-lm-state').textContent).toBe(
      'limitCheck.lm.notOnCircuit',
    );
    expect(screen.getByTestId('limit-check-open-load-management')).toBeTruthy();
  });

  it('says when load management is off at the site', () => {
    renderLine(
      status({
        status: 'out_of_date',
        method: 'evse_defaults_l0',
        loadManagement: { ...status().loadManagement, enabled: false },
      }),
    );
    expect(screen.getByText('limitCheck.lm.off')).toBeTruthy();
    expect(screen.getByTestId('limit-check-lm-state').textContent).toBe('limitCheck.lm.offNote');
    expect(screen.getByText('limitCheck.methodStatuses.out_of_date')).toBeTruthy();
  });

  it('shows a failed check', () => {
    renderLine(status({ status: 'failed' }));
    expect(screen.getByText('limitCheck.methodStatuses.failed')).toBeTruthy();
  });
});
