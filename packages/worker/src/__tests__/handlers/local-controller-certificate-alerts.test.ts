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

// Self-signed leaves of each key type; only their key type matters here.
const EC_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBjDCCATOgAwIBAgIUAM0vtCcF6JDDT9koZ6KukbS99zswCgYIKoZIzj0EAwIw',
  'HDEaMBgGA1UEAwwRbGMwMS5zaXRlLmV4YW1wbGUwHhcNMjYxMjIyMDExNjQwWhcN',
  'MzYxMjE5MDExNjQwWjAcMRowGAYDVQQDDBFsYzAxLnNpdGUuZXhhbXBsZTBZMBMG',
  'ByqGSM49AgEGCCqGSM49AwEHA0IABBi2mX8ahpaoKQsm63VVXsxSg8ZTk41XIO1Y',
  'QH/Oth3UdcgISoQsASxeO9N1BQq/js9ODaounI2OOLU0wtJr9OqjUzBRMB0GA1Ud',
  'DgQWBBTSUr+9Z0Db2RWnwaEfYjAe09tJATAfBgNVHSMEGDAWgBTSUr+9Z0Db2RWn',
  'waEfYjAe09tJATAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIGpX',
  'aUI7eU+bjbB/gwSRg0OS6VHe22MvcOL0NgkcuPwlAiB2cTazJOSUv8hWamNmyKhS',
  'sNCg5cn3tsE6WyAFADx61Q==',
  '-----END CERTIFICATE-----',
].join('\n');
const RSA_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIDGTCCAgGgAwIBAgIUexYxAAmiIXou3o5QiYAB0QuPTrcwDQYJKoZIhvcNAQEL',
  'BQAwHDEaMBgGA1UEAwwRbGMwMS5zaXRlLmV4YW1wbGUwHhcNMjYxMjIyMDExNjQw',
  'WhcNMzYxMjE5MDExNjQwWjAcMRowGAYDVQQDDBFsYzAxLnNpdGUuZXhhbXBsZTCC',
  'ASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBANHfc3l1uWCcWneE6NsMdDC6',
  'mMmUyozQ1X6HptuSf71FRavwRHA6DO/GobJ7ceyZymjRGylapZgHVj21IDgS0wYl',
  'IAtlvOL/o4YBD8OIfJ+VVu2MqF7RfZluD+luSQ1SF6g3lAIKR9/glynoyLSk4+ch',
  'IFdHXvtaaQF+h2sUDES+ZjKLRMKH+oFzqwd1pe7SrGCfgba4U/q/F7A7euxbVT7e',
  'kiTwQVpq0Mq4uHBckYjRECZdaFYYL2S/G1VW3TkENusZeH2Ay8G0NVsFrmIwUh1m',
  'ukirD7JlmX4JR9dJ9qRBRBtYACmKFhBo4HoMw1oLzztABFNQ4tSGqC3FuUoJQG8C',
  'AwEAAaNTMFEwHQYDVR0OBBYEFONLk7Q3O1m9FmyMPReFmnXSXro8MB8GA1UdIwQY',
  'MBaAFONLk7Q3O1m9FmyMPReFmnXSXro8MA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZI',
  'hvcNAQELBQADggEBAALiZHucwA/920ZhtOQDuZGUz5leIRqztBU57g2DMzoQQOUm',
  'ZJD7Swg23BV+QeHOosonmWuj1YULWGbJGzLi7+ijf9HMrwJnmug2Ig03NJ5VE6Ua',
  'SXVImX4DvsF7fYRMr268Upb0D8yMOZR4lWHu+Fk1JbtDnRy1RvGVePa07Emh3syE',
  'bnvxKuMwG4fz4IUpGIKFgfu5fZKl5rVm4mrhseEmgIn/vMHEL6neUfpgnq8Pyb6g',
  '0s4F1oWKny7Rt53MtemTZ6npaWqc7K4XF3TW6KZpZ6Rg/Pj+Cxw1sbGbJKyTYlr+',
  'cqvLutmyhc3+Cvt4dJ6X6Vve/TYi6cMfpISgoQk=',
  '-----END CERTIFICATE-----',
].join('\n');

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-15T12:00:00.000Z');
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() };
const pubsub = { publish: vi.fn(() => Promise.resolve()) };

function controller(
  daysLeft: number,
  alertedAt: number | null,
  certificate: string = EC_PEM,
  stationId = 'sta_lc',
): Record<string, unknown> {
  return {
    station_id: stationId,
    ocpp_id: 'LC-01',
    site_id: 'sit_1',
    dns_name: 'lc01.site.example',
    certificate,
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
    state.rows = [controller(13, 14), controller(40, null, EC_PEM, 'sta_lc2')];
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

describe('lcCertificateExpiryAlerts with an EC and an RSA certificate (A00.FR.421)', () => {
  beforeEach(() => {
    state.notify.mockClear();
    state.updated = 1;
    state.enabled = true;
  });

  it('alerts for an RSA certificate that expires before the renewed EC one', async () => {
    // The old EC certificate (10 days) was replaced by a renewed one (80 days); the RSA one has 12.
    state.rows = [controller(10, null), controller(80, null), controller(12, null, RSA_PEM)];
    expect(await lcCertificateExpiryAlerts(log as never, pubsub as never, NOW)).toBe(1);
    expect(state.notify).toHaveBeenCalledWith(
      'localController.CertificateExpiring',
      'sta_lc',
      expect.objectContaining({
        daysLeft: 14,
        expiresAt: new Date(NOW.getTime() + 12 * DAY).toISOString(),
      }),
      log,
      ['/t'],
    );
  });

  it('sends nothing once each key type has a renewed certificate', async () => {
    state.rows = [
      controller(10, null),
      controller(80, null),
      controller(12, null, RSA_PEM),
      controller(85, null, RSA_PEM),
    ];
    expect(await lcCertificateExpiryAlerts(log as never, pubsub as never, NOW)).toBe(0);
    expect(state.notify).not.toHaveBeenCalled();
  });

  it('decides each controller apart', async () => {
    state.rows = [controller(80, null), controller(5, null, EC_PEM, 'sta_lc2')];
    expect(await lcCertificateExpiryAlerts(log as never, pubsub as never, NOW)).toBe(1);
    expect(state.notify).toHaveBeenCalledTimes(1);
    expect(state.notify.mock.calls[0]?.[1]).toBe('sta_lc2');
  });
});
