// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Portal links are built from the resolved portal URL (Settings > Company >
// Portal URL, else PORTAL_URL). Only the resolvers read PORTAL_URL, plus the
// places that must stay on the deployment address, each named with its reason.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url));
const SCANNED = ['api', 'worker', 'services', 'payments', 'ocpp', 'ocpi', 'database', 'lib'];
const TOKEN_LINK = 'carries a token, owner 2026-12-17';

const ALLOWED: Record<string, string> = {
  'api/src/lib/portal-url.ts': 'the API resolver and its fallback',
  'worker/src/lib/portal-url.ts': 'the worker resolver',
  'ocpp/src/lib/config.ts':
    'the hosts the Local Controller CA refuses (owner: deployment address only)',
  'ocpp/src/lib/portal-url.ts': 'the OCPP resolver',
  'api/src/lib/webauthn.ts': 'driver passkeys stay bound to the deployment portal host (owner)',
  'api/src/routes/security-public.ts': 'passkey availability follows the passkey relying party',
  'api/src/lib/local-controller-dns.ts':
    'Local Controller served hosts stay on the deployment address (owner)',
  'api/src/routes/system.ts': 'System Information shows the PORTAL_URL the API runs with',
  'api/src/lib/driver-email-verification.ts': TOKEN_LINK,
  'api/src/services/driver-portal-access.service.ts': TOKEN_LINK,
  'api/src/services/fleet-invitation.service.ts': TOKEN_LINK,
  'api/src/services/payout-onboarding.service.ts': TOKEN_LINK,
  'api/src/routes/portal/auth.ts': `${TOKEN_LINK} (password reset, registration attempt)`,
};

/** A property read, a bracket read, or a destructuring that names PORTAL_URL. */
function readsPortalUrl(source: string): boolean {
  return (
    /\.PORTAL_URL\b/.test(source) ||
    /\[\s*['"`]PORTAL_URL['"`]\s*\]/.test(source) ||
    /\{[^{}]*\bPORTAL_URL\b[^{}]*\}\s*=[^=>]/.test(source)
  );
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name === '__integration__' || name === 'generated') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) files.push(path);
  }
  return files;
}

function readers(): string[] {
  const found: string[] = [];
  for (const pkg of SCANNED) {
    for (const file of sourceFiles(join(PACKAGES, pkg, 'src'))) {
      if (readsPortalUrl(readFileSync(file, 'utf8'))) {
        found.push(relative(PACKAGES, file).split('\\').join('/'));
      }
    }
  }
  return found.sort();
}

describe('portal URL readers', () => {
  it('finds every form of a read', () => {
    expect(readsPortalUrl('const a = config.PORTAL_URL;')).toBe(true);
    expect(readsPortalUrl("const a = process.env['PORTAL_URL'];")).toBe(true);
    expect(readsPortalUrl('const { PORTAL_URL } = config;')).toBe(true);
    expect(readsPortalUrl('const { CSMS_URL, PORTAL_URL: portal } = config;')).toBe(true);
    expect(readsPortalUrl('const url = await portalUrl();')).toBe(false);
    expect(readsPortalUrl('// mentions PORTAL_URL in a comment')).toBe(false);
  });

  it('reads PORTAL_URL only in the resolvers and the named exceptions', () => {
    expect(readers().filter((file) => !(file in ALLOWED))).toEqual([]);
  });

  it('lists no exception that no longer reads PORTAL_URL', () => {
    const found = new Set(readers());
    expect(Object.keys(ALLOWED).filter((file) => !found.has(file))).toEqual([]);
  });
});
