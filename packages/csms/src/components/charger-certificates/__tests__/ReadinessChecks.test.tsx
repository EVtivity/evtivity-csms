// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: { detail?: string }) =>
      (values?.detail ?? '') === '' ? key : `${key}(${values?.detail ?? ''})`,
  }),
}));

vi.mock('@/lib/auth', () => ({ useHasPermission: () => true }));

import { ReadinessChecks } from '../ReadinessChecks';

afterEach(cleanup);

// A user of some sites does not learn the names of the OCPP server processes.
it.each([
  ['ocpp-2', 'chargerCertificates.setup.fix.no_tls(ocpp-2)'],
  [null, 'chargerCertificates.setup.fix.no_tls_unnamed'],
])('says what to do with a process without encrypted connections: %s', (detail, text) => {
  render(
    <ReadinessChecks
      readiness={{
        ready: false,
        signsByHand: false,
        checks: [{ check: 'tls', state: 'problem', reason: 'no_tls', detail }],
      }}
    />,
  );
  screen.getByText(text);
});
