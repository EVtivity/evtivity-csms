// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { watchedLcCertificateExpiry } from '../local-controller-certificate-expiry.js';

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

const at = (iso: string) => new Date(iso);

describe('watchedLcCertificateExpiry (A00.FR.421: one certificate per key type)', () => {
  it('watches the newest certificate of a single key type, never an older one it replaced', () => {
    expect(
      watchedLcCertificateExpiry([
        { certificate: EC_PEM, validTo: '2027-01-10T00:00:00.000Z' },
        { certificate: EC_PEM, validTo: '2027-03-10T00:00:00.000Z' },
      ]),
    ).toEqual(at('2027-03-10T00:00:00.000Z'));
  });

  it('watches an RSA certificate that expires before a renewed EC one', () => {
    expect(
      watchedLcCertificateExpiry([
        { certificate: EC_PEM, validTo: '2027-01-10T00:00:00.000Z' },
        { certificate: EC_PEM, validTo: '2027-03-10T00:00:00.000Z' },
        { certificate: RSA_PEM, validTo: new Date('2027-01-20T00:00:00.000Z') },
      ]),
    ).toEqual(at('2027-01-20T00:00:00.000Z'));
  });

  it('watches the renewed RSA certificate once the RSA renewal is in, not the old one', () => {
    expect(
      watchedLcCertificateExpiry([
        { certificate: RSA_PEM, validTo: '2027-01-20T00:00:00.000Z' },
        { certificate: RSA_PEM, validTo: '2027-04-20T00:00:00.000Z' },
        { certificate: EC_PEM, validTo: '2027-03-10T00:00:00.000Z' },
      ]),
    ).toEqual(at('2027-03-10T00:00:00.000Z'));
  });

  it('keeps a leaf that does not parse in a group of its own', () => {
    expect(
      watchedLcCertificateExpiry([
        { certificate: EC_PEM, validTo: '2027-03-10T00:00:00.000Z' },
        { certificate: 'not a certificate', validTo: '2027-02-01T00:00:00.000Z' },
      ]),
    ).toEqual(at('2027-02-01T00:00:00.000Z'));
  });

  it('answers null without a dated certificate', () => {
    expect(watchedLcCertificateExpiry([])).toBeNull();
    expect(watchedLcCertificateExpiry([{ certificate: EC_PEM, validTo: 'never' }])).toBeNull();
  });
});
