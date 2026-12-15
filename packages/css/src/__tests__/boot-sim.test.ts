// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Ajv, type ValidateFunction } from 'ajv';
import addFormatsModule from 'ajv-formats';
import type postgres from 'postgres';
import type { OcppProtocol } from '@evtivity/lib/ocpp-version';
import { BOOT_SIM_FIELD_MAX_LENGTH, bootSimFields, resolveStationSim } from '../boot-sim.js';
import { StationSimulator, type StationConfig } from '../station-simulator.js';

const addFormats = addFormatsModule.default;
const ajv = new Ajv({ allErrors: true, strict: false, validateSchema: false });
addFormats(ajv);

const SCHEMA_FILES: Record<OcppProtocol, string> = {
  'ocpp1.6': 'ocpp-1.6/BootNotification.json',
  'ocpp2.0.1': 'ocpp-2.0.1/BootNotificationRequest.json',
  'ocpp2.1': 'ocpp-2.1/BootNotificationRequest.json',
};

function schema(protocol: OcppProtocol): Record<string, unknown> {
  const url = new URL(`../../../../schemas/${SCHEMA_FILES[protocol]}`, import.meta.url);
  const parsed = JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
  delete parsed['$id'];
  delete parsed['id'];
  delete parsed['$schema'];
  return parsed;
}

const validators = new Map<OcppProtocol, ValidateFunction>();
function validator(protocol: OcppProtocol): ValidateFunction {
  let v = validators.get(protocol);
  if (v == null) {
    v = ajv.compile(schema(protocol));
    validators.set(protocol, v);
  }
  return v;
}

function simLimits(protocol: OcppProtocol): { iccid: number; imsi: number } {
  const s = schema(protocol) as {
    properties: Record<string, { properties?: Record<string, unknown> }>;
    definitions?: Record<string, { properties: Record<string, { maxLength: number }> }>;
  };
  const props =
    protocol === 'ocpp1.6'
      ? (s.properties as unknown as Record<string, { maxLength: number }>)
      : s.definitions!['ModemType']!.properties;
  return { iccid: props['iccid']!.maxLength, imsi: props['imsi']!.maxLength };
}

const ICCID = '89014103211118510720';
const IMSI = '310410123456789';

function noopSql(): postgres.Sql {
  return ((..._args: unknown[]) => Promise.resolve([])) as unknown as postgres.Sql;
}

function makeSimulator(
  protocol: OcppProtocol,
  sim: { iccid?: string; imsi?: string },
): { sim: StationSimulator; sendCall: ReturnType<typeof vi.fn> } {
  const config: StationConfig = {
    id: 'css_test',
    stationId: 'TEST-001',
    ocppProtocol: protocol,
    securityProfile: 0,
    targetUrl: 'ws://localhost:7103',
    vendorName: 'TestVendor',
    model: 'TestModel',
    serialNumber: 'SN-1',
    firmwareVersion: '1.0',
    ...sim,
    evses: [],
  };
  const station = new StationSimulator(config, noopSql());
  const sendCall = vi.fn(async () => ({ status: 'Rejected', interval: 0 }));
  Object.defineProperty(station.client, 'sendCall', { value: sendCall, writable: true });
  Object.defineProperty(station.client, 'disconnect', { value: vi.fn(), writable: true });
  return { sim: station, sendCall };
}

async function bootPayload(
  protocol: OcppProtocol,
  sim: { iccid?: string; imsi?: string },
): Promise<Record<string, unknown>> {
  const { sim: station, sendCall } = makeSimulator(protocol, sim);
  await station.sendBootNotification('PowerUp');
  await station.stop();
  expect(sendCall).toHaveBeenCalledWith('BootNotification', expect.anything());
  return sendCall.mock.calls[0]![1] as Record<string, unknown>;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('BootNotification SIM fields', () => {
  it('uses the limit every schema sets for ICCID and IMSI', () => {
    for (const protocol of Object.keys(SCHEMA_FILES) as OcppProtocol[]) {
      expect(simLimits(protocol)).toEqual({
        iccid: BOOT_SIM_FIELD_MAX_LENGTH,
        imsi: BOOT_SIM_FIELD_MAX_LENGTH,
      });
    }
  });

  it('sends top-level iccid and imsi on OCPP 1.6', async () => {
    const payload = await bootPayload('ocpp1.6', { iccid: ICCID, imsi: IMSI });
    expect(payload['iccid']).toBe(ICCID);
    expect(payload['imsi']).toBe(IMSI);
    expect(payload).not.toHaveProperty('modem');
    expect(validator('ocpp1.6')(payload)).toBe(true);
  });

  it.each(['ocpp2.0.1', 'ocpp2.1'] as const)(
    'sends chargingStation.modem on %s',
    async (protocol) => {
      const payload = await bootPayload(protocol, { iccid: ICCID, imsi: IMSI });
      const cs = payload['chargingStation'] as Record<string, unknown>;
      expect(cs['modem']).toEqual({ iccid: ICCID, imsi: IMSI });
      expect(payload).not.toHaveProperty('iccid');
      expect(validator(protocol)(payload)).toBe(true);
    },
  );

  it.each(['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'] as const)(
    'sends no SIM field on %s when the station has none',
    async (protocol) => {
      const payload = await bootPayload(protocol, {});
      expect(payload).not.toHaveProperty('iccid');
      expect(payload).not.toHaveProperty('imsi');
      const cs = payload['chargingStation'] as Record<string, unknown> | undefined;
      expect(cs ?? {}).not.toHaveProperty('modem');
      expect(validator(protocol)(payload)).toBe(true);
    },
  );

  it.each(['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'] as const)(
    'sends only the ICCID on %s when the station has no IMSI',
    async (protocol) => {
      const payload = await bootPayload(protocol, { iccid: ICCID });
      const fields =
        protocol === 'ocpp1.6'
          ? payload
          : ((payload['chargingStation'] as Record<string, unknown>)['modem'] as Record<
              string,
              unknown
            >);
      expect(fields['iccid']).toBe(ICCID);
      expect(fields).not.toHaveProperty('imsi');
      expect(validator(protocol)(payload)).toBe(true);
    },
  );

  it.each(['ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'] as const)(
    'never sends a value over the schema limit on %s',
    async (protocol) => {
      const tooLong = '8'.repeat(BOOT_SIM_FIELD_MAX_LENGTH + 1);
      // The schema refuses the value the station leaves out.
      const refused =
        protocol === 'ocpp1.6'
          ? { chargePointVendor: 'V', chargePointModel: 'M', iccid: tooLong }
          : {
              chargingStation: { vendorName: 'V', model: 'M', modem: { iccid: tooLong } },
              reason: 'PowerUp',
            };
      expect(validator(protocol)(refused)).toBe(false);

      const payload = await bootPayload(protocol, { iccid: tooLong, imsi: IMSI });
      expect(JSON.stringify(payload)).not.toContain(tooLong);
      expect(validator(protocol)(payload)).toBe(true);
    },
  );
});

describe('bootSimFields', () => {
  it('keeps a value of exactly the limit and trims it', () => {
    const max = '8'.repeat(BOOT_SIM_FIELD_MAX_LENGTH);
    expect(bootSimFields({ iccid: ` ${max} `, imsi: IMSI })).toEqual({ iccid: max, imsi: IMSI });
  });

  it('drops empty, blank, null and too long values', () => {
    expect(bootSimFields({ iccid: '', imsi: '   ' })).toEqual({});
    expect(bootSimFields({ iccid: null, imsi: undefined })).toEqual({});
    expect(bootSimFields({ iccid: '8'.repeat(BOOT_SIM_FIELD_MAX_LENGTH + 1) })).toEqual({});
  });
});

describe('resolveStationSim', () => {
  const stored = { iccid: ICCID, imsi: IMSI };

  it('takes the override first', () => {
    expect(
      resolveStationSim({
        override: { iccid: '8944500000000000009', imsi: '234150000000009' },
        attached: { iccid: '8988303000000000001', imsi: null },
        stored,
      }),
    ).toEqual({ iccid: '8944500000000000009', imsi: '234150000000009' });
  });

  it('takes the attached SIM before the stored ICCID', () => {
    expect(
      resolveStationSim({ attached: { iccid: '8988303000000000001', imsi: null }, stored }),
    ).toEqual({ iccid: '8988303000000000001' });
  });

  it('adds the stored IMSI to an attached SIM without one when the ICCID names the same SIM', () => {
    // The SIM row holds the ICCID normalized; the station may report a trailing F.
    expect(
      resolveStationSim({
        attached: { iccid: '8901410321111851072', imsi: null },
        stored: { iccid: '8901410321111851072F', imsi: IMSI },
      }),
    ).toEqual({ iccid: '8901410321111851072', imsi: IMSI });
  });

  it('keeps the attached SIM IMSI over the stored one', () => {
    expect(
      resolveStationSim({ attached: { iccid: ICCID, imsi: '262019876543210' }, stored }),
    ).toEqual({ iccid: ICCID, imsi: '262019876543210' });
  });

  it('falls back to the stored ICCID and IMSI', () => {
    expect(resolveStationSim({ attached: null, stored })).toEqual(stored);
    expect(resolveStationSim({ stored: { iccid: null, imsi: null } })).toEqual({});
  });
});
