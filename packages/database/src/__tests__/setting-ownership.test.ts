// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEPLOYMENT_SETTING_KEYS,
  DEPLOYMENT_SETTING_PREFIXES,
  isDeploymentSetting,
} from '../../../../scripts/lib/setting-ownership.mjs';

describe('setting ownership', () => {
  it('keeps secrets, storage, mobile and the listed limits in deployment values', () => {
    for (const key of [
      'stripe.secretKeyEnc',
      'ai.anthropic.apiKeyEnc',
      'mobile.attestation.android.serviceAccountEnc',
      's3.endpoint',
      's3.bucket',
      'mobile.app.urlSchemes',
      'mobile.attestation.enabled',
      'notifications.webhookAllowedPrivateHosts',
      'guest.startsPerIpPerHour',
      'guest.declinesPerIpPerHour',
      'system.updateCheckEnabled',
    ]) {
      expect(isDeploymentSetting(key), key).toBe(true);
    }
  });

  it('moves every other setting to the dashboard', () => {
    for (const key of [
      'company.name',
      'company.vatId',
      'security.mfa.required',
      'ocpp.heartbeatInterval',
      'invoice.paymentTermsDays',
      'stationUnits.enabled',
      'pdf.footer',
      'guest.enabled',
      'company.city',
      'system.timezone',
      // A name that only starts like a prefix group is not in it.
      's3x.bucket',
      'mobileApp.enabled',
    ]) {
      expect(isDeploymentSetting(key), key).toBe(false);
    }
  });

  it('lists exact keys and dotted prefixes only', () => {
    expect([...DEPLOYMENT_SETTING_KEYS].sort()).toEqual([
      'guest.declinesPerIpPerHour',
      'guest.startsPerIpPerHour',
      'notifications.webhookAllowedPrivateHosts',
      'system.deploymentValues',
      'system.updateCheckEnabled',
    ]);
    expect([...DEPLOYMENT_SETTING_PREFIXES].sort()).toEqual(['mobile.', 's3.']);
  });
});
