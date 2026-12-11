// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', () => ({ api: {}, getApiErrorFieldDetails: () => ({}) }));

import { smtpDestinationChanged, smtpSaveBody } from '@/components/settings/NotificationSettings';

const STORED = {
  host: 'smtp.example.com',
  port: '587',
  username: 'mailer',
  password: 'stored-password',
  from: 'noreply@example.com',
};
const PROOF = { kind: 'password', password: 'current' } as const;

// Security review OO-1, case 709: the host and port decide where the SMTP
// password goes, so a change needs a proof and the password is sent with it.
describe('SMTP save body', () => {
  it('sees a new host or port as a destination change, not case or spaces', () => {
    expect(smtpDestinationChanged({ ...STORED, host: 'smtp.other.example' }, STORED)).toBe(true);
    expect(smtpDestinationChanged({ ...STORED, port: '25' }, STORED)).toBe(true);
    expect(smtpDestinationChanged({ ...STORED, host: ' SMTP.Example.com ' }, STORED)).toBe(false);
    expect(smtpDestinationChanged({ ...STORED, from: 'a@example.com' }, STORED)).toBe(false);
  });

  it('leaves an untouched password out while the host and port stay', () => {
    const body = smtpSaveBody({ ...STORED, username: 'other' }, STORED, STORED, null);
    expect(body).toEqual({
      host: 'smtp.example.com',
      port: 587,
      username: 'other',
      from: 'noreply@example.com',
    });
  });

  it('sends an edited password', () => {
    const body = smtpSaveBody({ ...STORED, password: 'new' }, STORED, STORED, null);
    expect(body.password).toBe('new');
  });

  it('sends the password and the proof with a new host', () => {
    const body = smtpSaveBody({ ...STORED, host: 'smtp.other.example' }, STORED, STORED, PROOF);
    expect(body).toMatchObject({
      host: 'smtp.other.example',
      password: 'stored-password',
      proof: PROOF,
    });
  });
});
