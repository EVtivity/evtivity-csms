// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import i18n, { loadLanguage } from '@/i18n';
import { actorDisplay, type AuditEntry } from '../EntityHistoryTab';

describe('actorDisplay', () => {
  it.each([
    ['en', 'System'],
    ['de', 'System'],
    ['es', 'Sistema'],
    ['zh', '系统'],
    ['zh-TW', '系統'],
  ])('shows the name of a job as the system in %s', async (language, system) => {
    await loadLanguage(language);
    const t = i18n.getFixedT(language);
    const actor = (kind: AuditEntry['actor'], actorLabel: string): string =>
      actorDisplay(t, { actor: kind, actorLabel } as AuditEntry);
    for (const job of [
      'reservation-expiry-check',
      'load_management',
      'terminal-webhook:idtech',
      'ocpp:GetInstalledCertificateIds',
      'login',
    ]) {
      expect(actor('system', job)).toBe(system);
    }
    expect(actor('ocpp', 'payment-gate')).toBe('OCPP');
  });
});
