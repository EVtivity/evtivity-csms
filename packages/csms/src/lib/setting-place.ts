// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where in Settings a setting key is edited, as the label keys of the tabs that lead
// to it. The first matching rule wins; the Integrations & Features tab holds the rest.
const PLACES: ReadonlyArray<[(key: string) => boolean, readonly string[]]> = [
  [(k) => k.startsWith('ocpp.'), ['settings.integrations', 'settings.ocppDefaults']],
  [
    (k) =>
      k === 'invoice.paymentTermsDays' ||
      k === 'invoice.attachPdfToDriverEmail' ||
      k === 'invoice.einvoiceDefaultFormat' ||
      k === 'fleet.invoiceRunDay',
    ['settings.payment'],
  ],
  [
    (k) => ['company.', 'system.', 'invoice.', 'pdf.'].some((prefix) => k.startsWith(prefix)),
    ['settings.companyInfo'],
  ],
  [
    (k) =>
      ['payments.', 'simulated.', 'adyen.', 'stripe.', 'prepaid.', 'paymentTerminals.'].some(
        (prefix) => k.startsWith(prefix),
      ),
    ['settings.payment'],
  ],
  [(k) => k.startsWith('security.') || k.startsWith('sso.'), ['settings.security']],
  [
    (k) =>
      ['ai.', 'aiInsights.', 'aiWorkers.', 'chatbotAi.', 'supportAi.', 'opsAi.', 'driverAi.'].some(
        (prefix) => k.startsWith(prefix),
      ),
    ['settings.chatbotAi'],
  ],
  [
    (k) => ['smtp.', 'twilio.', 'notifications.'].some((prefix) => k.startsWith(prefix)),
    ['settings.notification'],
  ],
  [(k) => k.startsWith('sustainability.'), ['settings.sustainability']],
  [(k) => k.startsWith('smartCharging.'), ['settings.smartCharging']],
];

const DEFAULT_PLACE = ['settings.integrations'] as const;

/** The label keys of the Settings tabs where the setting is edited, outermost first. */
export function settingPlace(key: string): readonly string[] {
  return PLACES.find(([matches]) => matches(key))?.[1] ?? DEFAULT_PLACE;
}
