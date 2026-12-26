// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one-time push of every member-held fleet RFID card as valid = false to a
// partner's Tokens receiver after the v0.1.53 upgrade (review b5 M1).

import { describe, it, expect, vi, beforeEach } from 'vitest';

let selectResults: unknown[][] = [];
const syncRows: Record<string, unknown>[] = [];
function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const m of ['from', 'where', 'limit', 'innerJoin', 'leftJoin'])
    chain[m] = vi.fn(() => chain);
  chain['then'] = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(selectResults.shift() ?? []).then(resolve);
  return chain;
}

const mocks = vi.hoisted(() => ({
  client: { put: vi.fn() },
  memberHeldFleetCardIds: vi.fn(),
  loadEmspTokens: vi.fn(),
}));

const { recordTokenOutcomes } = vi.hoisted(() => ({ recordTokenOutcomes: vi.fn() }));
vi.mock('../services/refused-tokens.js', () => ({ recordTokenOutcomes }));
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    select: vi.fn(() => makeChain()),
    selectDistinct: vi.fn(() => makeChain()),
    insert: vi.fn(() => {
      const chain: Record<string, unknown> = {
        values: vi.fn((v: Record<string, unknown>) => {
          syncRows.push(v);
          return chain;
        }),
      };
      chain['then'] = (resolve: (v: unknown) => unknown) =>
        Promise.resolve(undefined).then(resolve);
      return chain;
    }),
  },
  chargingStations: {},
  chargingSessions: { id: {} },
  evses: {},
  ocpiPartners: { id: {}, status: {} },
  ocpiPartnerEndpoints: {},
  ocpiLocationPublish: {},
  ocpiLocationPublishPartners: {},
  ocpiSyncLog: {},
  ocpiLocationAudience: {},
  isOperatorStation: vi.fn(),
  clearIdlingSettingCache: vi.fn(),
  clearSystemSettingsCache: vi.fn(),
}));
vi.mock('../lib/ocpi-client.js', () => ({
  OcpiClient: vi.fn(function OcpiClient() {
    return mocks.client;
  }),
}));
vi.mock('../lib/outbound-token.js', () => ({ getOutboundToken: vi.fn(async () => 'token') }));
vi.mock('../services/emsp-tokens.js', () => ({
  memberHeldFleetCardIds: mocks.memberHeldFleetCardIds,
  loadEmspTokens: mocks.loadEmspTokens,
  loadEmspTombstones: vi.fn(async () => []),
}));

const { pushFleetCardInvalidation } = await import('../services/push.service.js');

const PARTNER = {
  countryCode: 'NL',
  partyId: 'CPO',
  version: '2.2.1',
  status: 'connected',
  approvedRoles: ['CPO', 'EMSP'],
};
const TOKENS = 'https://partner.example/ocpi/2.2.1/tokens';

function card(i: number): Record<string, unknown> {
  return {
    idToken: `FLEET${String(i).padStart(4, '0')}`,
    tokenType: 'ISO14443',
    isActive: false,
    expiresAt: null,
    revokedAt: null,
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    tombstone: false,
  };
}

beforeEach(() => {
  selectResults = [];
  syncRows.length = 0;
  vi.clearAllMocks();
  mocks.client.put.mockResolvedValue({ status_code: 1000 });
});

describe('pushFleetCardInvalidation', () => {
  it('PUTs every member-held fleet card as valid = false, in chunks of 500', async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `dtk_${String(i)}`);
    mocks.memberHeldFleetCardIds.mockResolvedValue(ids);
    mocks.loadEmspTokens.mockImplementation(async (chunk: string[]) =>
      chunk.map((_, i) => card(i)),
    );
    selectResults = [[{ url: TOKENS }], [PARTNER]];

    expect(await pushFleetCardInvalidation('opr_1')).toBe(501);
    expect(mocks.loadEmspTokens).toHaveBeenCalledTimes(2);
    expect(mocks.loadEmspTokens.mock.calls[0]?.[0]).toHaveLength(500);
    expect(mocks.loadEmspTokens.mock.calls[1]?.[0]).toEqual(['dtk_500']);
    expect(mocks.client.put).toHaveBeenCalledTimes(501);
    const [url, body] = mocks.client.put.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toMatch(/\/tokens\/[A-Z]{2}\/[A-Z0-9]+\/FLEET0000\?type=RFID$/);
    expect(body['valid']).toBe(false);
  });

  it('counts a token the partner refuses with a client error as done', async () => {
    mocks.memberHeldFleetCardIds.mockResolvedValue(['dtk_1', 'dtk_2']);
    mocks.loadEmspTokens.mockResolvedValue([card(1), card(2)]);
    mocks.client.put
      .mockResolvedValueOnce({ status_code: 2001, status_message: 'Unknown token' })
      .mockResolvedValueOnce({ status_code: 1000 });
    selectResults = [[{ url: TOKENS }], [PARTNER]];
    expect(await pushFleetCardInvalidation('opr_1')).toBe(1);
  });

  it('throws on a server or transport error so the job retries', async () => {
    mocks.memberHeldFleetCardIds.mockResolvedValue(['dtk_1']);
    mocks.loadEmspTokens.mockResolvedValue([card(1)]);
    mocks.client.put.mockResolvedValueOnce({ status_code: 3000, status_message: 'down' });
    selectResults = [[{ url: TOKENS }], [PARTNER]];
    await expect(pushFleetCardInvalidation('opr_1')).rejects.toThrow('3000');
    expect(syncRows.at(-1)).toMatchObject({ status: 'failed' });
  });

  it('returns null for a partner without a Tokens receiver (it pulls)', async () => {
    selectResults = [[], [PARTNER]];
    expect(await pushFleetCardInvalidation('opr_1')).toBeNull();
    expect(mocks.memberHeldFleetCardIds).not.toHaveBeenCalled();
    expect(mocks.client.put).not.toHaveBeenCalled();
  });
});
