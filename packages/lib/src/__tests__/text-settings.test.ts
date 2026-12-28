// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { checkedTextSetting } from '../text-settings.js';

describe('checkedTextSetting', () => {
  it.each([
    ['marketing.gtagPortal', '', true],
    ['marketing.gtagPortal', 'G-ABCDEF1234', true],
    ['marketing.gtagCsms', 'UA-12345678-1', false],
    ['marketing.gtagCsms', 'AW-1234567890', false],
    ['marketing.gtagPortal', 'GTM-ABC1234', false],
    ['marketing.gtagPortal', 'my site', false],
    ['marketing.gtagPortal', 'G-ABC"><script>', false],
    ['sentry.dsn', '', true],
    ['sentry.dsn', 'https://abc@o1.ingest.example.com/42', true],
    ['sentry.dsn', 'https://o1.ingest.example.com/42', false],
    ['sentry.dsn', 'hello', false],
    ['company.contactEmail', 'wrong address', false],
    ['company.contactEmail', 'hello@example.com', true],
    ['company.supportEmail', '', true],
    ['company.themeColor', 'blue', false],
    ['company.themeColor', '#2563eb', true],
    ['ocpp.registrationPolicy', 'everyone', false],
    ['ocpp.registrationPolicy', 'open', true],
    ['payments.provider', 'wrong value', false],
    ['payments.provider', 'stripe', true],
    ['stationMessage.pricingFormat', 'short', false],
    ['adyen.environment', 'prod', false],
    ['adyen.liveRegion', 'eu', true],
  ])('%s = %j is accepted: %s', (key, value, valid) => {
    expect(checkedTextSetting(key)?.valid(value)).toBe(valid);
  });

  it('checks no other key', () => {
    expect(checkedTextSetting('company.name')).toBeNull();
  });
});
