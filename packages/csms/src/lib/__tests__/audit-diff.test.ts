// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { createInstance, type TFunction } from 'i18next';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import es from '@/i18n/locales/es.json';
import zh from '@/i18n/locales/zh.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import {
  auditFieldChanges,
  auditChoiceLabel,
  auditFieldLabel,
  humanizeFieldKey,
  isRedactedValue,
} from '../audit-diff';

describe('auditFieldChanges', () => {
  it('lists the union of keys and marks the changed ones', () => {
    const changes = auditFieldChanges(
      { name: 'Old', city: 'Berlin', gone: 1 },
      { name: 'New', city: 'Berlin', added: true },
    );
    expect(changes).toEqual([
      { key: 'name', before: 'Old', after: 'New', changed: true },
      { key: 'city', before: 'Berlin', after: 'Berlin', changed: false },
      { key: 'gone', before: 1, after: undefined, changed: false, notRecorded: 'after' },
      { key: 'added', before: undefined, after: true, changed: true, notRecorded: 'before' },
    ]);
  });

  it('leaves out what only says who may read the row', () => {
    const stamps = { auditSiteId: 'sit_1', auditSiteIds: ['sit_1'], auditReport: { type: 'nevi' } };
    const changes = auditFieldChanges({ name: 'A', ...stamps }, { name: 'B', ...stamps });
    expect(changes.map((c) => c.key)).toEqual(['name']);
  });

  it('shows an old station edit without calling the missing fields erased', () => {
    const changes = auditFieldChanges(
      { model: 'A', imsi: '26201', latitude: null, updatedAt: '1' },
      { model: 'B', updatedAt: '2' },
    );
    expect(changes.filter((c) => c.changed).map((c) => c.key)).toEqual(['model']);
    expect(changes.filter((c) => c.notRecorded === 'after').map((c) => c.key)).toEqual([
      'imsi',
      'latitude',
    ]);
  });

  it('counts an erased value and an emptied object as changes', () => {
    expect(auditFieldChanges({ phone: '1' }, { phone: null })[0]?.changed).toBe(true);
    const emptied = auditFieldChanges({ filter: { siteId: 'x' } }, { filter: null });
    expect(emptied.every((c) => c.changed || c.key === 'filter')).toBe(true);
    expect(emptied.some((c) => c.changed)).toBe(true);
  });

  it('flattens nested objects one level and compares arrays by value', () => {
    const changes = auditFieldChanges(
      { address: { city: 'A', zip: '1' }, tags: ['x', 'y'], deep: { a: { b: 1 } } },
      { address: { city: 'B', zip: '1' }, tags: ['x', 'y'], deep: { a: { b: 2 } } },
    );
    const byKey = Object.fromEntries(changes.map((c) => [c.key, c.changed]));
    expect(byKey).toEqual({
      'address.city': true,
      'address.zip': false,
      tags: false,
      'deep.a': true,
    });
  });

  it('shows a created row as after only and a deleted row as before only', () => {
    expect(auditFieldChanges(null, { name: 'A' })).toEqual([
      { key: 'name', before: undefined, after: 'A', changed: true },
    ]);
    expect(auditFieldChanges({ name: 'A' }, null)).toEqual([
      { key: 'name', before: 'A', after: undefined, changed: true },
    ]);
    expect(auditFieldChanges(null, null)).toEqual([]);
  });

  it('reads a bare value as one field', () => {
    expect(auditFieldChanges(1, 2)).toEqual([{ key: 'value', before: 1, after: 2, changed: true }]);
  });
});

describe('field labels', () => {
  it('humanizes stored keys', () => {
    expect(humanizeFieldKey('carbonRegionCode')).toBe('Carbon Region Code');
    expect(humanizeFieldKey('max_power_kw')).toBe('Max Power Kw');
    expect(humanizeFieldKey('address.postalCode')).toBe('Address Postal Code');
    expect(humanizeFieldKey('OCPPVersion')).toBe('Ocpp Version');
  });

  it('uses a translation when one exists, else the humanized key', () => {
    const t = ((key: string, opts: { defaultValue: string }) =>
      key === 'audit.fields.name' ? 'Name' : opts.defaultValue) as unknown as TFunction;
    expect(auditFieldLabel(t, 'name')).toBe('Name');
    expect(auditFieldLabel(t, 'siteId')).toBe('Site Id');
  });

  it('names a field of a nested record after both, and a value per record by its id', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    expect(auditFieldLabel(i18n.t, 'panel.voltageV')).toBe('Panel: Voltage (V)');
    expect(auditFieldLabel(i18n.t, 'targetFilter.vendorId')).toBe('Target Filter: Vendor');
    expect(auditFieldLabel(i18n.t, 'names.de')).toBe('Names: Deutsch');
    expect(auditFieldLabel(i18n.t, 'localEmaidCountry')).toBe('eMAID Country Code');
    expect(auditFieldLabel(i18n.t, 'localEmaidProviderId')).toBe('eMAID Provider ID');
    expect(auditFieldLabel(i18n.t, 'ocspAllowedPrivateHosts')).toBe(
      'OCSP Hosts on Private Networks',
    );
    expect(auditFieldLabel(i18n.t, 'maxContinuousKw.pnl_a1b2c3d4e5f6')).toBe(
      'Continuous Capacity (kW): pnl_a1b2c3d4e5f6',
    );
  });

  it.each(Object.entries({ en, de, es, zh, 'zh-TW': zhTW }))(
    'shows a fixed choice as its form does in %s',
    async (lng, locale) => {
      const i18n = createInstance();
      await i18n.init({ lng, resources: { [lng]: { translation: locale } } });
      const label = (key: string, value: unknown): string | null =>
        auditChoiceLabel(i18n.t, key, value);
      expect(label('siteType', 'parking_lot')).toBe(locale.sites.layoutSettings.siteTypeParkingLot);
      expect(label('chargerPlacement', 'lot_edge')).toBe(
        locale.sites.layoutSettings.chargerPlacementLotEdge,
      );
      expect(label('dataPlan', 'cellular')).toBe(locale.dataPlan.plans.cellular);
      expect(label('strategy', 'priority_based')).toBe(locale.loadManagement.priorityBased);
      expect(label('transformer.kind', 'step_down')).toBe(locale.loadManagement.kindStepDown);
      expect(label('freeVendEnabled', false)).toBe(locale.common.no);
      expect(label('stationMessageLanguage', 'de')).toBe('Deutsch');
      expect(label('name', 'parking_lot')).toBeNull();
    },
  );

  it('recognizes the redaction markers', () => {
    expect(isRedactedValue('<redacted>')).toBe(true);
    expect(isRedactedValue('[redacted]')).toBe(true);
    expect(isRedactedValue('redacted')).toBe(false);
    expect(isRedactedValue(null)).toBe(false);
  });
});

describe('labels of the rating of a unit', () => {
  it.each(Object.entries({ en, de, es, zh, 'zh-TW': zhTW }))(
    'are the ones of its form in %s',
    async (lng, locale) => {
      const i18n = createInstance();
      await i18n.init({ lng, resources: { [lng]: { translation: locale } } });
      expect(
        ['maxCurrentA', 'phases', 'maxPowerKw', 'continuousLoadPercent'].map((key) =>
          auditFieldLabel(i18n.t, `unitBudget.${key}`),
        ),
      ).toEqual([
        locale.loadManagement.unitBudgetMaxCurrent,
        locale.loadManagement.unitBudgetPhases,
        locale.loadManagement.unitBudgetMaxPower,
        locale.loadManagement.continuousLoad,
      ]);
      // The same key on a tariff is the limit of its sessions, not a fuse.
      expect(auditFieldLabel(i18n.t, 'maxCurrentA')).toBe(locale.pricing.maxCurrent);
    },
  );
});

describe('labels of the electricity rate fields', () => {
  const locales = { en, de, es, zh, 'zh-TW': zhTW };
  // What the electricity rate routes store: an update flat, a new and a deleted rate nested.
  const KEYS = [
    'electricityRateId',
    'ratePerKwh',
    'restrictions',
    'electricityRate.id',
    'electricityRate.siteId',
    'electricityRate.name',
    'electricityRate.ratePerKwh',
    'electricityRate.restrictions',
    'electricityRate.priority',
    'electricityRate.isDefault',
    'electricityRate.createdAt',
    'electricityRate.updatedAt',
    'electricityCostCents',
    'electricityCostsReplaced',
    'electricityCostsFilled',
    'sessionsWithoutElectricityCost',
  ];

  it.each(Object.entries(locales))('has a text for every field in %s', async (lng, locale) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation: locale } } });
    const labels = KEYS.map((key) => auditFieldLabel(i18n.t, key));
    expect(labels).not.toContain('Rate Per Kwh');
    for (const [i, key] of KEYS.entries()) {
      expect(i18n.exists(`audit.fields.${key}`), key).toBe(true);
      expect(labels[i]).not.toContain('returned an object');
    }
  });

  it('writes the unit as the form does', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
    expect(auditFieldLabel(i18n.t, 'ratePerKwh')).toBe(en.sites.ratePerKwh);
    expect(auditFieldLabel(i18n.t, 'electricityRate.ratePerKwh')).toBe(en.sites.ratePerKwh);
  });

  it('names the address and the state of a refused form as the form does', () => {
    for (const locale of Object.values(locales)) {
      expect(locale.audit.fields.address).toBe(locale.sites.address);
      expect(locale.audit.fields.state).toBe(locale.sites.state);
    }
  });

  it('names the settings of a Local Controller as its page does, in every language', async () => {
    for (const [lng, locale] of Object.entries(locales)) {
      const i18n = createInstance();
      await i18n.init({ lng, resources: { [lng]: { translation: locale } } });
      const { functions, csoName } = locale.localControllers;
      expect(auditFieldLabel(i18n.t, 'configuredFunctions')).toBe(functions.title);
      expect(auditFieldLabel(i18n.t, 'configuredCsoName')).toBe(csoName.title);
      expect(
        auditChoiceLabel(i18n.t, 'configuredFunctions', 'AuthorizationCache,LocalLoadBalancing'),
      ).toBe(`${functions.names.AuthorizationCache}, ${functions.names.LocalLoadBalancing}`);
      expect(auditChoiceLabel(i18n.t, 'configuredFunctions', 'Unknown')).toBe('Unknown');
    }
  });

  it('has words for the attachment of a SIM in every language', async () => {
    for (const [lng, locale] of Object.entries(locales)) {
      const i18n = createInstance();
      await i18n.init({ lng, resources: { [lng]: { translation: locale } } });
      for (const key of ['imsiChanged', 'attachment', 'confirmed', 'detachReason', 'source']) {
        expect(i18n.exists(`audit.fields.${key}`), `${lng} ${key}`).toBe(true);
      }
      const reasons = locale.sims.detail.attachments.reason;
      expect(auditChoiceLabel(i18n.t, 'attachment.detachReason', 'iccid_changed')).toBe(
        reasons.iccidChanged,
      );
      expect(auditChoiceLabel(i18n.t, 'attachment.source', 'imported')).toBe(
        locale.sims.detail.attachments.sourceLabel.imported,
      );
      expect(auditChoiceLabel(i18n.t, 'source', 'imported')).toBeNull();
    }
  });
});
