// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import deTexts from '@/i18n/locales/de.json';
import enTexts from '@/i18n/locales/en.json';
import esTexts from '@/i18n/locales/es.json';
import zhTexts from '@/i18n/locales/zh.json';
import zhTWTexts from '@/i18n/locales/zh-TW.json';
import {
  CONNECTOR_STATUSES,
  OPERATOR_STATUS_LABELS,
  withStatusLabels,
} from '@evtivity/lib/charger-status';
import { stateText } from '../state-text';

// The texts as the CSMS loads them (`src/i18n/index.ts`).
const de = withStatusLabels(deTexts, OPERATOR_STATUS_LABELS.de);
const en = withStatusLabels(enTexts, OPERATOR_STATUS_LABELS.en);
const es = withStatusLabels(esTexts, OPERATOR_STATUS_LABELS.es);
const zh = withStatusLabels(zhTexts, OPERATOR_STATUS_LABELS.zh);
const zhTW = withStatusLabels(zhTWTexts, OPERATOR_STATUS_LABELS['zh-TW']);

// Every state a badge shows has a text in every language: German and Spanish badges keep the
// letters as they are, so a raw state would show as `pending`.

const SCHEMA = Object.values(
  import.meta.glob<string>('../../../../database/src/schema/*.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
).join('\n');
const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The values of a state list of the database. */
function valuesOf(name: string): string[] {
  if (name === 'connector_status') return [...CONNECTOR_STATUSES];
  const list = new RegExp(`pgEnum\\(\\s*'${name}',\\s*\\[([^\\]]*)\\]`).exec(SCHEMA)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
}

/** Where the badge of each state list takes its texts from. */
const OWN_TEXTS: Record<string, string> = {
  session_status: 'status',
  connector_status: 'status',
  charging_station_status: 'status',
  onboarding_status: 'status',
  authorize_outcome: 'tokens.outcomes',
  certificate_status: 'pnc',
  csr_status: 'pnc',
  firmware_update_status: 'stations.firmwareStatuses',
  firmware_campaign_status: 'firmwareCampaigns.statuses',
  firmware_campaign_station_status: 'firmwareCampaigns.stationStatuses',
  ocpi_partner_status: 'roaming.partnerStatuses',
  ocpi_cdr_push_status: 'roaming.pushStatuses',
  support_case_status: 'supportCases.statuses',
};
/** Shown through `stateText`. */
const SHARED_TEXTS = [
  'reservation_status',
  'notification_status',
  'charging_profile_push_status',
  'charging_profile_push_station_status',
  'config_template_push_status',
  'config_template_push_station_status',
  'display_message_status',
  'guest_session_status',
  'session_status',
  'octt_run_status',
  'worker_job_status',
];
/** Answers of a station and of the CSMS that are no list of the database. */
const ANSWERS = [
  ...['Accepted', 'Rejected', 'RebootRequired', 'NotSupported', 'NotSupportedAttributeType'],
  ...['UnknownComponent', 'UnknownVariable', 'Blocked', 'Expired', 'Invalid', 'Unknown'],
  // Commands of a maintenance (`commandStatus`).
  ...['accepted', 'scheduled', 'rejected', 'failed', 'offline'],
];

function textAt(locale: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], locale);
}

describe.each([
  ['en', en],
  ['de', de],
  ['es', es],
  ['zh', zh],
  ['zh-TW', zhTW],
])('the states of the badges in %s', (_, locale) => {
  it.each(Object.entries(OWN_TEXTS))('%s', (list, namespace) => {
    const values = valuesOf(list);
    expect(values.length).toBeGreaterThan(1);
    const missing = values.filter((v) => typeof textAt(locale, `${namespace}.${v}`) !== 'string');
    expect(missing).toEqual([]);
  });

  it('those shown through stateText', () => {
    const t = ((key: string, o: { defaultValue: string }) =>
      textAt(locale, key) ?? `raw ${o.defaultValue}`) as unknown as TFunction;
    const values = SHARED_TEXTS.flatMap((list) => {
      expect(valuesOf(list).length, list).toBeGreaterThan(1);
      return valuesOf(list);
    });
    const raw = [...values, ...ANSWERS].filter((v) => stateText(t, v).startsWith('raw '));
    expect(raw).toEqual([]);
  });
});

describe('stateText', () => {
  it('shows a state without a text as words', () => {
    const t = ((_: string, o: { defaultValue: string }) => o.defaultValue) as unknown as TFunction;
    expect(stateText(t, 'not_known_yet')).toBe('Not Known Yet');
    expect(stateText(t, 'NotKnownYet')).toBe('Not Known Yet');
  });

  it('no badge shows a status field raw', () => {
    const raw = Object.entries(SOURCES).flatMap(([file, text]) =>
      [...text.matchAll(/<Badge\b[^]*?<\/Badge>/g)]
        .filter(([badge]) => />\s*\{(?:[\w?.]+\.)?\w*[sS]tatus\}\s*<\/Badge>$/.test(badge))
        .map(([badge]) => `${file}: ${badge.slice(-60)}`),
    );
    // The first is a translated label.
    expect(raw.filter((entry) => !entry.includes('SystemInfoDialog'))).toEqual([]);
  });
});
