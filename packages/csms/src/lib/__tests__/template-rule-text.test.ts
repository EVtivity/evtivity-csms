// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import de from '@/i18n/locales/de.json';
import source from '../../../../api/src/lib/charging-profile-template-rules.ts?raw';
import { templateRuleText } from '../template-rule-text';

const i18n = createInstance({ lng: 'de', resources: { de: { translation: de } } });
await i18n.init();

describe('templateRuleText', () => {
  it('has a text for every rule the API checks', () => {
    const messages = [
      ...source.matchAll(/(?:message:\s*|wrongPeriods\(\s*)(?:'([^']+)'|`([^`]+)`)/g),
    ].map((m) => (m[1] ?? m[2] ?? '').replace(/\$\{[^}]+\}/g, '1024'));
    expect(messages.length).toBeGreaterThanOrEqual(9);
    for (const message of messages) {
      expect(templateRuleText(i18n.t, message), message).toBeTruthy();
    }
  });

  it('shows the rule in the language of the user and leaves other texts alone', () => {
    expect(templateRuleText(i18n.t, 'The first schedule period must start at 0')).toBe(
      de.smartCharging.firstSlotStart,
    );
    expect(templateRuleText(i18n.t, 'Another reason')).toBeNull();
  });
});
