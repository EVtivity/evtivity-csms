// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';

const csms = import.meta.glob<string>('../{lib,hooks,components,payments}/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const portal = import.meta.glob<string>(
  '../../../portal/src/{lib,hooks,components,payments}/**/*.{ts,tsx}',
  { query: '?raw', import: 'default', eager: true },
);

/**
 * The CSMS and the portal keep their own UI code, and these files are the same
 * text in both. A change to one is a change to the other: the sign-in, card and password rules in
 * them must not drift apart. A file that has to differ leaves the list.
 */
const SAME = [
  'lib/legal-html.ts',
  'lib/passkey-unavailable.ts',
  'lib/password-rules.ts',
  'lib/recovery-codes-file.ts',
  'lib/support-system-message.ts',
  'lib/version.ts',
  'hooks/use-charging-point-path.ts',
  'hooks/use-connector-type-label.ts',
  'hooks/use-placed-beside.ts',
  'hooks/use-prefetched-options.ts',
  'components/ButtonPendingLabel.tsx',
  'components/ErrorBoundary.tsx',
  'components/LiveStatus.tsx',
  'components/RecordPage.tsx',
  'components/ServerDown.tsx',
  'components/ui/apex-chart-stops.ts',
  'components/ui/apex-chart.tsx',
  'components/ui/button-spinner.tsx',
  'components/ui/card-section.tsx',
  'components/ui/copy-feedback.tsx',
  'components/ui/count-badge.tsx',
  'components/ui/section-heading.tsx',
  'components/ui/spinner.tsx',
  'components/ui/status-dot.tsx',
  'components/ui/timezone-select.tsx',
  'components/ui/tooltip.tsx',
  'payments/registry.ts',
  'payments/stripe/load.ts',
];

it.each(SAME)('%s is the same in the CSMS and the portal', (file) => {
  expect(csms[`../${file}`]).toBeTruthy();
  expect(portal[`../../../portal/src/${file}`]).toBe(csms[`../${file}`]);
});
