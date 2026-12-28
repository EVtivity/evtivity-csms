// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', () => ({ api: {}, getApiErrorFieldDetails: () => ({}) }));

import { smtpDestinationChanged, smtpSaveBody } from '@/components/settings/NotificationSettings';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.system:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

// No GET returns the stored password (case 759): the form loads it empty.
const STORED = {
  host: 'smtp.example.com',
  port: '587',
  username: 'mailer',
  password: '',
  from: 'noreply@example.com',
};
const PROOF = { kind: 'password', password: 'current' } as const;
const CONFIGURED = { value: null, configured: true };

// The host and port decide where the SMTP
// password goes, so a change needs a proof and a stored password never follows
// it. Case 759: the stored password is never shown, so it goes only when typed
// or removed.
describe('SMTP save body', () => {
  it('sees a new host or port as a destination change, not case or spaces', () => {
    expect(smtpDestinationChanged({ ...STORED, host: 'smtp.other.example' }, STORED)).toBe(true);
    expect(smtpDestinationChanged({ ...STORED, port: '25' }, STORED)).toBe(true);
    expect(smtpDestinationChanged({ ...STORED, host: ' SMTP.Example.com ' }, STORED)).toBe(false);
    expect(smtpDestinationChanged({ ...STORED, from: 'a@example.com' }, STORED)).toBe(false);
  });

  it('leaves an empty password out while the host and port stay, so the stored one stays', () => {
    const body = smtpSaveBody(
      { ...STORED, username: 'other' },
      STORED,
      STORED,
      null,
      CONFIGURED,
      false,
    );
    // Only the edited field goes: the sender and the server another person set stay.
    expect(body).toEqual({ username: 'other' });
  });

  it('sends a typed password with the server it is for', () => {
    const body = smtpSaveBody(
      { ...STORED, password: 'new' },
      STORED,
      STORED,
      null,
      CONFIGURED,
      false,
    );
    expect(body).toEqual({ host: 'smtp.example.com', port: 587, password: 'new' });
  });

  it('sends an empty password on an explicit remove', () => {
    const body = smtpSaveBody(STORED, STORED, STORED, null, CONFIGURED, true);
    expect(body.password).toBe('');
  });

  it('sends an empty password and the proof with a new host when none is typed', () => {
    const body = smtpSaveBody(
      { ...STORED, host: 'smtp.other.example' },
      STORED,
      STORED,
      PROOF,
      CONFIGURED,
      false,
    );
    expect(body).toMatchObject({ host: 'smtp.other.example', password: '', proof: PROOF });
  });

  it('sends a typed password with a new host', () => {
    const body = smtpSaveBody(
      { ...STORED, host: 'smtp.other.example', password: 'typed' },
      STORED,
      STORED,
      PROOF,
      CONFIGURED,
      false,
    );
    expect(body.password).toBe('typed');
  });
});
