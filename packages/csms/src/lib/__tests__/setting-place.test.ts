// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { settingPlace } from '../setting-place';

describe('settingPlace', () => {
  it('names the Settings tab of each setting group', () => {
    expect(settingPlace('ocpp.heartbeatInterval')).toEqual([
      'settings.integrations',
      'settings.ocppDefaults',
    ]);
    expect(settingPlace('company.name')).toEqual(['settings.companyInfo']);
    expect(settingPlace('system.timezone')).toEqual(['settings.companyInfo']);
    expect(settingPlace('invoice.epcQrEnabled')).toEqual(['settings.companyInfo']);
    expect(settingPlace('invoice.paymentTermsDays')).toEqual(['settings.payment']);
    expect(settingPlace('invoice.einvoiceDefaultFormat')).toEqual(['settings.payment']);
    expect(settingPlace('payments.preAuthAmountCents')).toEqual(['settings.payment']);
    expect(settingPlace('security.mfa.required')).toEqual(['settings.security']);
    expect(settingPlace('sso.enabled')).toEqual(['settings.security']);
    expect(settingPlace('aiInsights.cooldownMinutes')).toEqual(['settings.chatbotAi']);
    expect(settingPlace('smtp.host')).toEqual(['settings.notification']);
    expect(settingPlace('sustainability.avgMpg')).toEqual(['settings.sustainability']);
    expect(settingPlace('smartCharging.defaultMaxPowerW')).toEqual(['settings.smartCharging']);
    expect(settingPlace('guest.enabled')).toEqual(['settings.integrations']);
  });
});
