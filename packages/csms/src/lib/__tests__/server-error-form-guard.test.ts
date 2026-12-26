// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

/**
 * A field the API refused never blocks the next submit. 16 create pages merged
 * the refusal of the last save into the checks before a submit
 * (`{ ...getValidationErrors(), ...getApiErrorFieldDetails(mutation.error) }`),
 * so a corrected form sent nothing until the page was reloaded. Forms show
 * refusals through `useFormErrors` (`hooks/use-form-errors.ts`) and submit on
 * their own checks alone.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.{ts,tsx}', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Files that read the refused fields themselves, with the reason. */
const ALLOWED: Record<string, string> = {
  'hooks/use-form-errors.ts': 'the shared solution',
  'lib/api.ts': 'defines it',
  'payments/api.ts': 'reads the reason of a declined payment, not a form field',
  'components/roaming/TariffMappingFields.tsx':
    'display only: both pages submit on tariffMappingErrors(values, null, t) and reset on a change',
  'pages/RoamingTariffMappingCreate.tsx': 'hides the general line while a field shows the refusal',
  'pages/RoamingTariffMappingDetail.tsx': 'hides the general line while a field shows the refusal',
  'components/TemplateEditPanel.tsx': 'shows the reason in the message of a failed save',
  'components/settings/PaymentProviderSettings.tsx': 'display only: the provider that was refused',
  'components/settings/PaymentWebhookSetup.tsx':
    'display only: cleared when the web address changes',
  'components/settings/SitePayoutAccountCard.tsx': 'the refused field in the message',
  'components/settings/NotificationSettings.tsx': 'the reason of a refused preview',
};

const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const files = Object.entries(SOURCES).map(
  ([path, source]) =>
    [path.replace(/^\.\.\/\.\.\//, '').replace(/^\.\.\//, 'lib/'), code(source)] as const,
);

describe('server refusals in forms', () => {
  it('reads refused fields only through useFormErrors', () => {
    const offenders = files
      .filter(
        ([file, source]) => source.includes('getApiErrorFieldDetails(') && ALLOWED[file] == null,
      )
      .map(([file]) => file);
    expect(offenders).toEqual([]);
    expect(files.filter(([, source]) => source.includes('useFormErrors(')).length).toBeGreaterThan(
      15,
    );
  });

  it('never submits on the merged errors', () => {
    const offenders = files
      .filter(([, source]) => /\{ errors, saveError \} = useFormErrors\(/.test(source))
      .filter(([, source]) => /Object\.keys\(errors\)\.length/.test(source))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });

  it('keeps each exception in use', () => {
    const using = files
      .filter(([, source]) => source.includes('getApiErrorFieldDetails'))
      .map(([file]) => file);
    expect(Object.keys(ALLOWED).filter((file) => !using.includes(file))).toEqual([]);
  });
});
