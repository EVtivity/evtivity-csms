// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';
import type { PubSubClient } from '@evtivity/lib';

const { mockWriteAudit, mockSend, mockMarkFailed } = vi.hoisted(() => ({
  mockWriteAudit: vi.fn(),
  mockSend: vi.fn(),
  mockMarkFailed: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  certificateAuditLog: 'certificate_audit_log',
  writeAudit: mockWriteAudit,
}));

// The store and send itself runs against a real database in v21/106.
vi.mock('../services/pki/station-certificate-signing.js', () => ({
  describeCertificate: vi.fn(),
  leafPem: vi.fn(),
  sendSignedCertificate: mockSend,
}));
vi.mock('../services/pki/csr-requests.js', () => ({ markCsrFailed: mockMarkFailed }));

const { handleCsrSigned } = await import('../services/pki/certificate-projections.js');

const payload = {
  csrId: 42,
  requestId: 7,
  certificateChain: '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----',
  certificateType: 'ChargingStationCertificate',
  providerReference: 'hub-ref-1',
};

function makeSql(provider: string | null = 'hubject'): postgres.Sql {
  return vi.fn((strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes("key = 'pnc.provider'")) {
      return Promise.resolve(provider == null ? [] : [{ value: provider }]);
    }
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
}

const pubsub = {} as PubSubClient;

describe('handleCsrSigned', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSend.mockResolvedValue('sent');
  });

  it('audits the signed CSR as a system row labeled with the PKI provider, without the chain', async () => {
    await handleCsrSigned(makeSql(), 'CS-1', 'sta-uuid', payload, pubsub);
    expect(mockWriteAudit).toHaveBeenCalledWith(
      { table: 'certificate_audit_log', idColumn: 'certificate_id' },
      {
        entityId: '42',
        entityIdSnapshot: '42',
        action: 'csr_signed',
        actor: 'system',
        actorLabel: 'pki:hubject',
        after: {
          status: 'signed',
          stationId: 'sta-uuid',
          certificateType: 'ChargingStationCertificate',
          providerReference: 'hub-ref-1',
        },
      },
      undefined,
      expect.anything(),
    );
    expect(JSON.stringify(mockWriteAudit.mock.calls[0])).not.toContain('BEGIN CERTIFICATE');
    expect(mockSend).toHaveBeenCalledWith(expect.anything(), pubsub, {
      ...payload,
      repeat: false,
    });
  });

  it('labels the default provider manual when pnc.provider is unset', async () => {
    await handleCsrSigned(makeSql(null), 'CS-1', 'sta-uuid', payload, pubsub);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({ actorLabel: 'pki:manual' });
  });

  it('audits nothing when the CSR is no longer open (replayed event)', async () => {
    mockSend.mockResolvedValue('not_open');
    await handleCsrSigned(makeSql(), 'CS-1', 'sta-uuid', payload, pubsub);
    expect(mockWriteAudit).not.toHaveBeenCalled();
    expect(mockMarkFailed).not.toHaveBeenCalled();
  });

  it('ends the request when the provider signed another key', async () => {
    mockSend.mockResolvedValue('other_key');
    await handleCsrSigned(makeSql(), 'CS-1', 'sta-uuid', payload, pubsub);
    expect(mockMarkFailed).toHaveBeenCalledWith(42, expect.stringContaining('other_key'));
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });
});
