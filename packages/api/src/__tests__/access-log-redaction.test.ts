// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { generateKeyPairSync } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  REDACTED,
  redactAccessLogBody,
  redactClientLogMetadata,
  redactStoredLogMetadata,
} from '../lib/access-log-redaction.js';

describe('redactAccessLogBody', () => {
  it.each([
    'certificate',
    'certificates',
    'certificateChain',
    'signedCertificateChain',
    'cert',
    'clientCert',
    'caCert',
  ])('never keeps the certificate text %s', (field) => {
    expect(redactAccessLogBody('', { [field]: 'MIIB' })).toEqual({
      [field]: REDACTED,
    });
  });

  it('keeps only the host of a web call address, on write and on read', () => {
    const body = {
      channel: 'webhook',
      recipient: 'https://user:s771@hook.test/s771?key=s771',
      rule: { notifyRecipient: 'https://hook.test/s771' },
    };
    const logged = {
      channel: 'webhook',
      recipient: 'hook.test',
      rule: { notifyRecipient: 'hook.test' },
    };
    expect(redactAccessLogBody('/v1/ocpp-event-settings', body)).toEqual(logged);
    expect(redactStoredLogMetadata('api', '/v1/ocpp-event-settings', body)).toEqual(logged);
    expect(JSON.stringify(redactClientLogMetadata({ path: '/x', body }))).not.toContain('s771');
    expect(redactAccessLogBody('', { channel: 'email', recipient: 'ops@test.com' })).toEqual({
      channel: 'email',
      recipient: 'ops@test.com',
    });
  });

  it('takes a missing channel as unknown, and keeps a host shortened before', () => {
    expect(redactAccessLogBody('', { notifyRecipient: 'hook.test/s771' })).toEqual({
      notifyRecipient: '',
    });
    expect(redactAccessLogBody('', { notifyRecipient: 'ops@test.com' })).toEqual({
      notifyRecipient: 'ops@test.com',
    });
    const logged = { channel: 'webhook', recipient: 'hook.test' };
    expect(redactStoredLogMetadata('api', '/v1/ocpp-event-settings', logged)).toEqual(logged);
  });

  it('redacts a private key the paste damaged, in any field', () => {
    for (const value of ['----- begin private key -----', 'MIIB\n-----END EC PRIVATE KEY-----']) {
      expect(redactAccessLogBody('', { note: value })).toEqual({ note: REDACTED });
    }
  });

  it('redacts a private key without the usual first line, in any field', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    for (const note of [
      privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
      JSON.stringify(privateKey.export({ format: 'jwk' })),
      'PuTTY-User-Key-File-3: ecdsa-sha2-nistp256\nPrivate-Lines: 1\nAAAAIQC7',
    ]) {
      expect(redactAccessLogBody('', { note })).toEqual({ note: REDACTED });
    }
    expect(redactAccessLogBody('', { note: 'Ask for the private key' })).toEqual({
      note: 'Ask for the private key',
    });
  });

  it('redacts the SAML reply and its RelayState of the SSO callback', () => {
    const out = redactAccessLogBody('/v1/auth/sso/callback', {
      SAMLResponse: 'PHNhbWxwOlJlc3BvbnNl',
      RelayState: 'state-abc',
    });
    expect(out).toEqual({ SAMLResponse: REDACTED, RelayState: REDACTED });
  });

  it('redacts the Stripe webhook signing secret and secret key on PUT /v1/settings/stripe', () => {
    const out = redactAccessLogBody('/v1/settings/stripe', {
      secretKey: 'sk_test_abc',
      webhookSecret: 'whsec_abc',
      publishableKey: 'pk_test_abc',
      preAuthAmountCents: 2000,
    });
    expect(out).toEqual({
      secretKey: REDACTED,
      webhookSecret: REDACTED,
      publishableKey: 'pk_test_abc',
      preAuthAmountCents: 2000,
    });
  });

  it('redacts the start key of a guest, which opens the session like its token', () => {
    const body = { startKey: 'ab'.repeat(32), guestEmail: 'walt@example.com' };
    for (const route of [
      '/v1/portal/guest/start/:stationId/:evseId',
      '/v1/portal/guest/start-result/:stationId/:evseId',
    ]) {
      expect(redactAccessLogBody(route, body)).toEqual({
        startKey: REDACTED,
        guestEmail: 'w***@example.com',
      });
    }
  });

  it('redacts credential fields outside /v1/settings by name', () => {
    expect(
      redactAccessLogBody('/v1/pnc/settings', {
        hubjectClientSecret: 's3cret',
        hubjectClientId: 'client',
      }),
    ).toEqual({ hubjectClientSecret: REDACTED, hubjectClientId: 'client' });
    expect(
      redactAccessLogBody('/v1/ocpi/partners', {
        name: 'Partner',
        partnerRegistrationToken: 'tok',
      }),
    ).toEqual({ name: 'Partner', partnerRegistrationToken: REDACTED });
    expect(
      redactAccessLogBody('/v1/users/me/ai', { provider: 'anthropic', apiKey: 'key' }),
    ).toEqual({ provider: 'anthropic', apiKey: REDACTED });
    // The SIM provider settings: the Hologram API key and the 1NCE client secret.
    expect(
      redactAccessLogBody('/v1/settings/sim-providers', {
        hologram: { enabled: true, orgId: '42', apiKey: 'holo-key' },
        '1nce': { enabled: true, clientId: 'client-1', clientSecret: 'one-secret' },
      }),
    ).toEqual({
      hologram: { enabled: true, orgId: '42', apiKey: REDACTED },
      '1nce': { enabled: true, clientId: 'client-1', clientSecret: REDACTED },
    });
    expect(redactAccessLogBody('/v1/x', { accessKeyId: 'AKIA', secretAccessKey: 'k' })).toEqual({
      accessKeyId: REDACTED,
      secretAccessKey: REDACTED,
    });
  });

  it('redacts passwords, bearer tokens, one-time codes and certificates', () => {
    expect(
      redactAccessLogBody('/v1/portal/auth/login', {
        email: 'a@b.c',
        password: 'pw',
        refreshToken: 'r',
        mfaToken: 'm',
        token: 't',
        recaptchaToken: 'c',
        code: '123456',
        certificate: '-----BEGIN',
      }),
    ).toEqual({
      email: 'a***@b.c',
      password: REDACTED,
      refreshToken: REDACTED,
      mfaToken: REDACTED,
      token: REDACTED,
      recaptchaToken: REDACTED,
      code: REDACTED,
      certificate: REDACTED,
    });
  });

  it('redacts MFA recovery codes in the verify body and any list of codes', () => {
    const out = redactAccessLogBody('/v1/auth/mfa/verify', {
      mfaToken: 'jwt',
      recoveryCode: 'abcde-fghjk',
      nested: { recoveryCodes: ['abcde-fghjk', 'mnpqr-stuvw'] },
    });
    expect(out).toEqual({
      mfaToken: REDACTED,
      recoveryCode: REDACTED,
      nested: { recoveryCodes: REDACTED },
    });
  });

  it('redacts WebAuthn registration and assertion bodies', () => {
    expect(
      redactAccessLogBody('/v1/auth/webauthn/verify', {
        mfaToken: 'jwt',
        credential: { id: 'cred', response: { signature: 'sig' } },
      }),
    ).toEqual({ mfaToken: REDACTED, credential: REDACTED });
    expect(
      redactAccessLogBody('/v1/other', {
        response: {
          clientDataJSON: 'a',
          attestationObject: 'b',
          authenticatorData: 'c',
          userHandle: 'd',
        },
      }),
    ).toEqual({
      response: {
        clientDataJSON: REDACTED,
        attestationObject: REDACTED,
        authenticatorData: REDACTED,
        userHandle: REDACTED,
      },
    });
  });

  it('logs the avatar upload requests as sent: file name, type, size and the quarantine key only', () => {
    // The presigned POST policy and signature are in the reply, which is never logged.
    const upload = { fileName: 'me.jpg', contentType: 'image/jpeg', fileSize: 1234 };
    expect(redactAccessLogBody('/v1/portal/driver/avatar/upload-url', upload)).toEqual(upload);
    const confirm = {
      s3Key: 'ai-uploads/quarantine/avatars/drv_1/0b9a4c1e-2d3f-4a5b-8c7d-9e0f1a2b3c4d/avatar',
      s3Bucket: 'bucket',
    };
    expect(redactAccessLogBody('/v1/portal/driver/avatar/image', confirm)).toEqual(confirm);
  });

  it('logs a battery or solar reading as sent: it holds no secret', () => {
    const reading = {
      reportedAt: '2026-11-03T12:00:00.000Z',
      powerKw: -40,
      availableKw: 120,
      socPercent: 55,
    };
    expect(redactAccessLogBody('/v1/sites/sit_a/energy-assets/ena_a/reading', reading)).toEqual(
      reading,
    );
  });

  it('keeps OCPP idToken identifiers and token metadata', () => {
    expect(
      redactAccessLogBody('/v1/tokens', {
        idToken: 'RFID1234',
        tokenType: 'ISO14443',
        tokenIds: ['a'],
      }),
    ).toEqual({ idToken: 'RFID1234', tokenType: 'ISO14443', tokenIds: ['a'] });
    // One RFID card is logged alike as a token and as the card of a fleet.
    const card = { idToken: 'RFID1234', label: 'Van 1' };
    for (const route of ['/v1/tokens/:id', '/v1/fleets/:id/cards']) {
      expect(redactAccessLogBody(route, card)).toEqual(card);
    }
  });

  it('redacts nested secret fields and *Enc keys', () => {
    expect(
      redactAccessLogBody('/v1/x', {
        smtp: { host: 'h', passwordEnc: 'p' },
        items: [{ secret: 's', name: 'n' }],
      }),
    ).toEqual({
      smtp: { host: 'h', passwordEnc: REDACTED },
      items: [{ secret: REDACTED, name: 'n' }],
    });
  });

  it('redacts the value of a generic settings write but not elsewhere', () => {
    expect(redactAccessLogBody('/v1/settings/smtp.passwordEnc', { value: 'pw' })).toEqual({
      value: REDACTED,
    });
    expect(redactAccessLogBody('/v1/stations/abc', { value: 'kept' })).toEqual({ value: 'kept' });
  });

  it('masks station passwords in OCPP command bodies (2.1 and 1.6)', () => {
    const v21 = redactAccessLogBody('/v1/ocpp/commands/v21/SetVariables', {
      stationId: 'CS-1',
      setVariableData: [
        {
          component: { name: 'SecurityCtrlr' },
          variable: { name: 'BasicAuthPassword' },
          attributeValue: 'SeedStationPass1234',
        },
      ],
    });
    expect(JSON.stringify(v21)).not.toContain('SeedStationPass1234');
    const v16 = redactAccessLogBody('/v1/ocpp/commands/v16/ChangeConfiguration', {
      stationId: 'CS-1',
      key: 'AuthorizationKey',
      value: '5365656453746174',
    });
    expect(v16).toEqual({ stationId: 'CS-1', key: 'AuthorizationKey', value: '[redacted]' });
    expect(
      redactAccessLogBody('/v1/ocpp/commands/v16/ChangeConfiguration', {
        key: 'HeartbeatInterval',
        value: '300',
      }),
    ).toEqual({ key: 'HeartbeatInterval', value: '300' });
  });

  it('masks the password of file transfer URLs in OCPP command and firmware campaign bodies', () => {
    const url = 'sftp://logs:UrlSecret99@logs.example.com:22/upload';
    const masked = 'sftp://logs:[redacted]@logs.example.com:22/upload';
    expect(
      redactAccessLogBody('/v1/ocpp/commands/v21/GetLog', {
        stationId: 'CS-1',
        logType: 'DiagnosticsLog',
        requestId: 1,
        log: { remoteLocation: url },
      }),
    ).toEqual({
      stationId: 'CS-1',
      logType: 'DiagnosticsLog',
      requestId: 1,
      log: { remoteLocation: masked },
    });
    expect(
      redactAccessLogBody('/v1/ocpp/commands/v16/GetDiagnostics', {
        stationId: 'CS-1',
        location: url,
      }),
    ).toEqual({ stationId: 'CS-1', location: masked });
    expect(
      redactAccessLogBody('/v1/ocpp/commands/v21/UpdateFirmware', {
        stationId: 'CS-1',
        requestId: 2,
        firmware: { location: url, retrieveDateTime: '2026-10-27T00:00:00Z' },
      }),
    ).toEqual({
      stationId: 'CS-1',
      requestId: 2,
      firmware: { location: masked, retrieveDateTime: '2026-10-27T00:00:00Z' },
    });
    expect(
      redactAccessLogBody('/v1/ocpp/commands/v16/UpdateFirmware', {
        stationId: 'CS-1',
        location: url,
        retrieveDate: '2026-10-27T00:00:00Z',
      }),
    ).toEqual({ stationId: 'CS-1', location: masked, retrieveDate: '2026-10-27T00:00:00Z' });
    expect(
      redactAccessLogBody('/v1/firmware-campaigns', { name: 'Fall rollout', firmwareUrl: url }),
    ).toEqual({ name: 'Fall rollout', firmwareUrl: masked });
    expect(
      redactAccessLogBody('/v1/ocpp/commands/v21/GetLog', {
        log: { remoteLocation: 'https://logs.example.com/upload' },
      }),
    ).toEqual({ log: { remoteLocation: 'https://logs.example.com/upload' } });
  });

  it('stores a URL password the masker cannot show masked as the redaction marker', () => {
    // The route refuses these with 400, but the access log stores the body.
    for (const location of [
      'ftp://logs:Pa ss99@files.example.com/up',
      'ftp://logs:Pa\tss99@files.example.com/up',
      'ftp://logs:Pa/ss99@files.example.com/up',
      'sftp://logs:Pa?ss99@files.example.com/up',
    ]) {
      const stored = redactAccessLogBody('/v1/ocpp/commands/v21/GetLog', {
        stationId: 'CS-1',
        log: { remoteLocation: location },
        note: [location],
      });
      expect(JSON.stringify(stored), location).not.toContain('ss99');
      expect(stored).toMatchObject({ stationId: 'CS-1', log: { remoteLocation: REDACTED } });
    }
  });

  it('stores only the row count of a SIM import, never its ICCIDs or IMSIs', () => {
    const rows = [
      { iccid: '8900000000000000300', imsi: '310260000000001', label: 'Kiosk', stationId: 'CS-1' },
      { iccid: '8900000000000000318', imsi: null, label: null, stationId: null },
    ];
    const out = redactAccessLogBody('/v1/sims/import', { rows, updateExisting: true });
    expect(out).toEqual({ rows: 2, updateExisting: true });
    expect(JSON.stringify(out)).not.toContain('8900000000000000300');
  });

  it('stores only the row count of a token and a site import, also of a row logged before', () => {
    const cards = { rows: [{ idToken: 'CARD-1', driverEmail: 'a@b.example' }, { idToken: 'C2' }] };
    const sites = { rows: [{ siteName: 'North', address: '1 Main St' }], updateExisting: false };
    expect(redactAccessLogBody('/v1/tokens/import', cards)).toEqual({ rows: 2 });
    expect(redactAccessLogBody('/v1/sites/import', sites)).toEqual({
      rows: 1,
      updateExisting: false,
    });
    expect(redactStoredLogMetadata('api', '/v1/tokens/import', cards)).toEqual({ rows: 2 });
    // What is stored now reads the same.
    expect(redactStoredLogMetadata('api', '/v1/tokens/import', { rows: 2 })).toEqual({ rows: 2 });
  });

  it('logs only the size of a departure CSV import', () => {
    const csv = 'vehicle,departureAt,route\r\nBUS-7,2030-03-04T06:00:00Z,Route 12\n\n';
    const out = redactAccessLogBody('/v1/fleets/:id/departures/import', { csv });
    expect(out).toEqual({ csvBytes: Buffer.byteLength(csv, 'utf8'), csvRows: 2 });
    expect(JSON.stringify(out)).not.toContain('BUS-7');
  });

  it('logs only the size of a fleet RFID card CSV import', () => {
    const csv = 'idToken,tokenType,label,memberEmail\r\nCARD-1,ISO14443,Van 1,a@b.example\n';
    const out = redactAccessLogBody('/v1/fleets/:id/cards/import', { csv });
    expect(out).toEqual({ csvBytes: Buffer.byteLength(csv, 'utf8'), csvRows: 2 });
    expect(JSON.stringify(out)).not.toContain('CARD-1');
    expect(JSON.stringify(out)).not.toContain('a@b.example');
  });

  it('redacts an IMSI wherever it is sent', () => {
    expect(
      redactAccessLogBody('/v1/sims/:id', { label: 'Kiosk', imsi: '310260000000001' }),
    ).toEqual({ label: 'Kiosk', imsi: REDACTED });
    expect(
      redactAccessLogBody('/v1/stations/:id', {
        iccid: '8900000000000000300',
        imsi: '310260000000001',
      }),
    ).toEqual({ iccid: '8900000000000000300', imsi: REDACTED });
  });
});

// The metadata a CSMS or portal client reports for its action log entry.
describe('redactClientLogMetadata', () => {
  it('redacts a nested proof password and provider secrets in the reported body', () => {
    const out = redactClientLogMetadata({
      path: '/v1/settings/stripe',
      body: {
        secretKey: 'sk_live_x',
        connectWebhookSecret: 'whsec_x',
        publishableKey: 'pk_live_x',
        proof: { kind: 'password', password: 'P@ss' },
      },
    });
    expect(out).toEqual({
      path: '/v1/settings/stripe',
      body: {
        secretKey: REDACTED,
        connectWebhookSecret: REDACTED,
        publishableKey: 'pk_live_x',
        proof: { kind: 'password', password: REDACTED },
      },
      bodyRedacted: true,
    });
  });

  it('applies the rules of the reported path, without its query', () => {
    const out = redactClientLogMetadata({
      path: '/v1/settings/googleMaps.apiKeyEnc?x=1',
      body: { value: 'AIzaSecret' },
    });
    expect(out['body']).toEqual({ value: REDACTED });
  });

  it('redacts secret names outside the body and in arrays', () => {
    const out = redactClientLogMetadata({
      path: '/v1/x',
      token: 't',
      body: [{ recoveryCode: 'r' }],
    });
    expect(JSON.stringify(out)).not.toMatch(/"t"|"r"/);
    expect(out['bodyRedacted']).toBe(true);
  });

  it('keeps no CSV, import rows or settings value whatever form the reported path takes', () => {
    const csv = 'idToken,tokenType,label,memberEmail\nCARD-SECRET-1,ISO14443,Van,m@x.example\n';
    for (const path of [
      '/v1/fleets/flt_123/cards/import',
      '/v1/fleets/flt_123/departures/import/',
      '/V1/Fleets/flt_123/Cards/Import',
      '/v1/fleets/flt%5F123/cards%2Fimport',
      '/v1/other',
      42,
    ]) {
      const out = redactClientLogMetadata({ path, body: { csv } });
      expect(out['body'], String(path)).toEqual({
        csvBytes: Buffer.byteLength(csv, 'utf8'),
        csvRows: 2,
      });
    }
    for (const path of [
      '/v1/SETTINGS/googleMaps.apiKeyEnc/',
      '/v1/settings%2FgoogleMaps.apiKeyEnc',
      '/v1/x',
    ]) {
      const out = redactClientLogMetadata({ path, body: { value: 'AIzaSecret' } });
      expect(out['body'], path).toEqual({ value: REDACTED });
    }
    const rows = redactClientLogMetadata({
      path: '/v1/SIMS/import/',
      body: { rows: [{ iccid: '8900000000000000300' }] },
    });
    expect(rows['body']).toEqual({ rows: 1 });
    const otherRows = redactClientLogMetadata({
      path: '/v1/sims/import;x',
      body: { rows: [{ iccid: '8900000000000000300' }, { iccid: '8900000000000000301' }] },
    });
    expect(otherRows['body']).toEqual({ rows: 2 });
  });

  it('survives a malformed escape in the reported path', () => {
    const out = redactClientLogMetadata({ path: '/v1/settings/%E0%A4%A', body: { value: 'k' } });
    expect(out['body']).toEqual({ value: REDACTED });
  });

  it('marks an entry without metadata', () => {
    expect(redactClientLogMetadata(undefined)).toEqual({ bodyRedacted: true });
  });
});

describe('HMAC keys and PEM private keys', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIEv\n-----END PRIVATE KEY-----';

  it('redacts the Adyen hmacKey', () => {
    const out = redactAccessLogBody('/v1/settings/adyen', {
      hmacKey: 'AA11',
      merchantAccount: 'M',
    });
    expect(out).toEqual({ hmacKey: REDACTED, merchantAccount: 'M' });
  });

  it('redacts a PEM private key in any field', () => {
    const out = redactAccessLogBody('/v1/css/stations', { clientKey: pem, name: 'SIM' });
    expect(JSON.stringify(out)).not.toContain('MIIEv');
    expect(out['name']).toBe('SIM');
    expect(redactAccessLogBody('/v1/x', { note: '-----BEGIN EC PRIVATE KEY-----\nabc' })).toEqual({
      note: REDACTED,
    });
  });
});

describe('redactStoredLogMetadata', () => {
  it('redacts a client row on read, a spoofed mark included, without adding the mark', () => {
    const out = redactStoredLogMetadata('action', null, {
      path: '/v1/settings/stripe',
      clientReported: true,
      body: { secretKey: 'sk', proof: { password: 'p' } },
    });
    expect(out).toEqual({
      path: '/v1/settings/stripe',
      clientReported: true,
      body: { secretKey: REDACTED, proof: { password: REDACTED } },
    });
    const spoofed = redactStoredLogMetadata('portal', null, {
      bodyRedacted: true,
      body: { value: 'AIza', hmacKey: 'h' },
    });
    expect(spoofed).toEqual({ bodyRedacted: true, body: { value: REDACTED, hmacKey: REDACTED } });
  });

  it('redacts an api row by its path rules on read', () => {
    expect(
      redactStoredLogMetadata('api', '/v1/settings/adyen', { hmacKey: 'h', merchantAccount: 'M' }),
    ).toEqual({ hmacKey: REDACTED, merchantAccount: 'M' });
    expect(redactStoredLogMetadata('api', '/v1/settings/x', { value: 'v' })).toEqual({
      value: REDACTED,
    });
  });

  it('leaves empty and non-object metadata alone', () => {
    expect(redactStoredLogMetadata('api', null, null)).toBeNull();
    expect(redactStoredLogMetadata('action', null, ['a'])).toEqual(['a']);
  });
});
