// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  updated: 1,
  enabled: true,
  notify: vi.fn((..._args: unknown[]) => Promise.resolve(1)),
}));

vi.mock('@evtivity/database', () => ({
  isLocalControllerEnabled: () => Promise.resolve(state.enabled),
  client: (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('UPDATE local_controllers')) return Promise.resolve({ count: state.updated });
    return Promise.resolve(state.rows);
  },
}));

vi.mock('@evtivity/services/local-controller-alerts', () => ({
  LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT: 'localController.CertificateExpiring',
  notifyLocalControllerOperators: state.notify,
}));

vi.mock('@evtivity/services/template-dirs', () => ({ ALL_TEMPLATES_DIRS: ['/t'] }));

const { lcCertificateAlertStep, lcCertificateExpiryAlerts } =
  await import('../../handlers/local-controller-certificate-alerts.js');

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-15T12:00:00.000Z');
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
const pubsub = { publish: vi.fn(() => Promise.resolve()) };

function controller(daysLeft: number, alertedAt: number | null): Record<string, unknown> {
  return {
    station_id: 'sta_lc',
    ocpp_id: 'LC-01',
    site_id: 'sit_1',
    dns_name: 'lc01.site.example',
    valid_to: new Date(NOW.getTime() + daysLeft * DAY).toISOString(),
    certificate_alert_days: alertedAt,
  };
}

describe('LCCertificate alert steps (F11)', () => {
  it('alerts at 30, 14 and 7 days left, never above 30', () => {
    expect(lcCertificateAlertStep(31 * DAY)).toBeNull();
    expect(lcCertificateAlertStep(30 * DAY)).toBe(30);
    expect(lcCertificateAlertStep(15 * DAY)).toBe(30);
    expect(lcCertificateAlertStep(14 * DAY)).toBe(14);
    expect(lcCertificateAlertStep(8 * DAY)).toBe(14);
    expect(lcCertificateAlertStep(7 * DAY)).toBe(7);
    expect(lcCertificateAlertStep(0)).toBe(7);
  });
});

describe('lcCertificateExpiryAlerts emails', () => {
  beforeEach(() => {
    state.notify.mockClear();
    pubsub.publish.mockClear();
    state.updated = 1;
    state.enabled = true;
  });

  it('does nothing while Local Controllers are off', async () => {
    state.rows = [controller(13, 30)];
    state.enabled = false;
    expect(await lcCertificateExpiryAlerts(log as never, pubsub as never, NOW)).toBe(0);
    expect(state.notify).not.toHaveBeenCalled();
    expect(pubsub.publish).not.toHaveBeenCalled();
  });

  it('emails the operators once when a certificate reaches a step', async () => {
    state.rows = [controller(13, 30)];
    const alerted = await lcCertificateExpiryAlerts(log as never, pubsub as never, NOW, ['/x']);
    expect(alerted).toBe(1);
    expect(state.notify).toHaveBeenCalledTimes(1);
    expect(state.notify).toHaveBeenCalledWith(
      'localController.CertificateExpiring',
      'sta_lc',
      {
        dnsName: 'lc01.site.example',
        daysLeft: 14,
        expiresAt: new Date(NOW.getTime() + 13 * DAY).toISOString(),
      },
      log,
      ['/x'],
    );
  });

  it('sends nothing for a step already alerted or above 30 days', async () => {
    state.rows = [controller(13, 14), controller(40, null)];
    expect(await lcCertificateExpiryAlerts(log as never, pubsub as never, NOW)).toBe(0);
    expect(state.notify).not.toHaveBeenCalled();
  });

  it('sends nothing when another run claimed the step first', async () => {
    state.rows = [controller(6, 14)];
    state.updated = 0;
    expect(await lcCertificateExpiryAlerts(log as never, pubsub as never, NOW)).toBe(0);
    expect(state.notify).not.toHaveBeenCalled();
  });
});
