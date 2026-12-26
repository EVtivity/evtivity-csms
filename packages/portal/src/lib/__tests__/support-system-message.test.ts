// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import i18next from 'i18next';
import de from '../../i18n/locales/de.json';
import { supportSystemMessageLabel } from '../support-system-message';

const i18n = i18next.createInstance();
await i18n.init({ lng: 'de', resources: { de: { translation: de } } });
const say = (body: string): string => supportSystemMessageLabel(i18n.t, body);

// `packages/lib` tests that every text the service writes is parsed.
describe('the notes of a support case in the language of the driver', () => {
  it('names the change and its values, and shows an unknown text as stored', () => {
    const { statuses, system } = de.supportCases;
    expect(say('Status changed from open to resolved')).toBe(
      system.statusChanged.replace('{{from}}', statuses.open).replace('{{to}}', statuses.resolved),
    );
    expect(say('Closed by the driver')).toBe(system.driverClosed);
    expect(say('Assigned to Anna Berg')).toBe(system.assigned.replace('{{name}}', 'Anna Berg'));
    expect(say('Something else')).toBe('Something else');
  });
});
