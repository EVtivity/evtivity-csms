// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ParseKeys, TFunction } from 'i18next';
import { stateText } from '@/lib/state-text';
import { isUiLanguage, LANGUAGE_NAMES } from '@evtivity/lib/languages';
import { parseLocalControllerFunctions } from '@evtivity/lib/local-controller-functions';
import { DESIGNER_SITE_TYPES } from '@evtivity/lib/site-layout-design';

/** The marker values the API and the database write for a hidden secret. */
const REDACTED_VALUES = new Set(['<redacted>', '[redacted]']);

export interface AuditFieldChange {
  /** Field key, nested keys one level deep joined with a dot (`address.city`). */
  key: string;
  before: unknown;
  after: unknown;
  /** Whether the value differs between before and after. */
  changed: boolean;
  /** The side that holds no value for the field at all (an erased field holds null). */
  notRecorded?: 'before' | 'after';
}

/** What the API reads to decide who may see a row: no change of the record. */
const ACCESS_STAMPS = new Set(['auditSiteId', 'auditSiteIds', 'auditReport']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The snapshot as fields. A non-object snapshot (a bare value) is one field
 * named `value`; nested objects are flattened one level with dotted keys.
 */
function flatten(snapshot: unknown): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  if (snapshot == null) return fields;
  if (!isPlainObject(snapshot)) {
    fields.set('value', snapshot);
    return fields;
  }
  for (const [key, value] of Object.entries(snapshot)) {
    if (ACCESS_STAMPS.has(key)) continue;
    if (isPlainObject(value) && Object.keys(value).length > 0) {
      for (const [inner, innerValue] of Object.entries(value)) {
        fields.set(`${key}.${inner}`, innerValue);
      }
    } else {
      fields.set(key, value);
    }
  }
  return fields;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether the snapshot holds the field, also as an emptied parent (`address: null`). */
function records(snapshot: unknown, fields: Map<string, unknown>, key: string): boolean {
  if (fields.has(key)) return true;
  const [parent = key] = key.split('.');
  return isPlainObject(snapshot) && parent in snapshot;
}

/**
 * Every field of an audit row's before and after snapshots, in the order they
 * first appear (before first), with whether each changed.
 *
 * With both snapshots, a field that only one holds is `notRecorded` on the
 * other. Only in before: nothing says it changed (station edits up to v0.1.56
 * stored a full row before and a partial one after). Only in after: a fact of
 * the event, such as the reply of a station. `updatedAt` moves with every
 * edit and never counts as a change.
 */
export function auditFieldChanges(before: unknown, after: unknown): AuditFieldChange[] {
  const b = flatten(before);
  const a = flatten(after);
  const keys = [...b.keys(), ...[...a.keys()].filter((k) => !b.has(k))];
  return keys.map((key) => {
    const bv = b.get(key);
    const av = a.get(key);
    if (before != null && after != null) {
      if (!records(after, a, key)) {
        return { key, before: bv, after: av, changed: false, notRecorded: 'after' as const };
      }
      if (!records(before, b, key)) {
        return { key, before: bv, after: av, changed: true, notRecorded: 'before' as const };
      }
      if (key === 'updatedAt') return { key, before: bv, after: av, changed: false };
    }
    return { key, before: bv, after: av, changed: !sameValue(bv, av) };
  });
}

export function isRedactedValue(value: unknown): boolean {
  return typeof value === 'string' && REDACTED_VALUES.has(value);
}

/** A stored field key as words, in title case like the labels: `carbonRegionCode` -> `Carbon Region Code`. */
export function humanizeFieldKey(key: string): string {
  const words = key
    .split('.')
    .map((part) =>
      part
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .trim(),
    )
    .filter((part) => part !== '')
    .join(' ')
    .toLowerCase();
  if (words === '') return key;
  return words.replace(/(^| )[a-z]/g, (start) => start.toUpperCase());
}

/** Whether a field holds an amount of money in cents (`prepaidBalanceCents`, `limit_cents`). */
export function isCentsField(key: string): boolean {
  return /(?:Cents|_cents)$/.test(key);
}

/** Fields whose form label is not the one of `audit.fields`, such as those of a nested record. */
const FORM_FIELD_LABELS: Record<string, ParseKeys> = {
  'unitBudget.maxCurrentA': 'loadManagement.unitBudgetMaxCurrent',
  'unitBudget.phases': 'loadManagement.unitBudgetPhases',
  'unitBudget.maxPowerKw': 'loadManagement.unitBudgetMaxPower',
  'unitBudget.continuousLoadPercent': 'loadManagement.continuousLoad',
  'idtech.apiKey': 'paymentTerminals.settings.apiKey',
  'idtech.apiSecret': 'paymentTerminals.settings.apiSecret',
  'idtech.webhookSecret': 'paymentTerminals.settings.webhookSecret',
  configuredFunctions: 'localControllers.functions.title',
  configuredCsoName: 'localControllers.csoName.title',
  localEmaidCountry: 'settings.pncEmaidCountry',
  localEmaidProviderId: 'settings.pncEmaidProviderId',
  ocspAllowedPrivateHosts: 'settings.pncOcspAllowedPrivateHosts',
};

/** Whether the form labels this field on its own, so its record is not named beside it. */
export const hasFormLabel = (key: string): boolean => Object.hasOwn(FORM_FIELD_LABELS, key);

/**
 * The field's label: an `audit.fields.<key>` translation, else the humanized key. The texts are
 * those of the forms (`field-names.test.ts`), so a history and a refused save name a field alike.
 */
export function auditFieldLabel(t: TFunction, key: string): string {
  const formLabel = FORM_FIELD_LABELS[key];
  if (formLabel != null) return t(formLabel);
  const own: string = t(`audit.fields.${key}`, { defaultValue: '' });
  if (own !== '') return own;
  // A field of a nested record: `panel.voltageV` is the Voltage (V) of the Panel.
  const dot = key.indexOf('.');
  if (dot > 0) {
    const [record, field] = [key.slice(0, dot), key.slice(dot + 1)];
    // A text per language (`names.de`) goes by the name of the language.
    if (isUiLanguage(field)) return `${auditFieldLabel(t, record)}: ${LANGUAGE_NAMES[field]}`;
    const name = RECORD_ID.test(field) ? field : auditFieldLabel(t, field);
    return `${auditFieldLabel(t, record)}: ${name}`;
  }
  return humanizeFieldKey(isCentsField(key) ? key.replace(/_?cents$/i, '') : key);
}

/** An id of ours (`pnl_a1b2c3d4e5f6`), the key of a value per record. */
const RECORD_ID = /^[a-z]{3}_[0-9a-z]{12}$/;

/** The label of each fixed choice, by the field that stores it. */
const CHOICES: Record<string, Record<string, string>> = {
  holdRelease: {
    released: 'paymentTerminals.payments.release.released',
    nothing_to_release: 'paymentTerminals.payments.release.nothing_to_release',
    not_confirmed: 'paymentTerminals.payments.release.not_confirmed',
  },
  siteType: Object.fromEntries(
    DESIGNER_SITE_TYPES.map((type) => [type, `layoutDesigner.siteTypes.${type}`]),
  ),
  chargerPlacement: {
    islands: 'sites.layoutSettings.chargerPlacementIslands',
    lot_edge: 'sites.layoutSettings.chargerPlacementLotEdge',
  },
  dataPlan: {
    wifi_or_wired: 'dataPlan.plans.wifi_or_wired',
    cellular: 'dataPlan.plans.cellular',
  },
  strategy: {
    equal_share: 'loadManagement.equalShare',
    priority_based: 'loadManagement.priorityBased',
    departure_aware: 'loadManagement.departureAware',
  },
  kind: { service: 'loadManagement.kindService', step_down: 'loadManagement.kindStepDown' },
  type: { battery: 'loadManagement.assetTypeBattery', solar: 'loadManagement.assetTypeSolar' },
  gridCharging: {
    never: 'loadManagement.gridChargingNever',
    possible: 'loadManagement.gridChargingPossible',
  },
  telemetry: {
    none: 'loadManagement.telemetryNone',
    api: 'loadManagement.telemetryApi',
    simulated: 'loadManagement.telemetrySimulated',
  },
  detachReason: {
    detached: 'sims.detail.attachments.reason.detached',
    iccid_changed: 'sims.detail.attachments.reason.iccidChanged',
    replaced: 'sims.detail.attachments.reason.replaced',
    displaced: 'sims.detail.attachments.reason.displaced',
    deactivated: 'sims.detail.attachments.reason.deactivated',
    site_moved: 'sims.detail.attachments.reason.siteMoved',
  },
  // Other histories have a source of their own.
  'attachment.source': {
    reported: 'sims.detail.attachments.sourceLabel.reported',
    entered: 'sims.detail.attachments.sourceLabel.entered',
    attached: 'sims.detail.attachments.sourceLabel.attached',
    imported: 'sims.detail.attachments.sourceLabel.imported',
  },
  // Why a reservation ended.
  reason: Object.fromEntries(
    [
      'driver_initiated',
      'operator_manual',
      'expired_no_show',
      'station_rejected_occupied',
      'station_rejected_other',
      'station_offline_at_activation',
      'maintenance',
      'system_cleanup',
      'station_no_response',
      'station_unavailable_during_hold',
      'evse_in_use_at_activation',
      'station_faulted_at_activation',
    ].map((reason) => [reason, `reservations.cancelReason.${reason}`]),
  ),
  // A support case; other records store a number as their priority.
  priority: Object.fromEntries(
    ['low', 'medium', 'high', 'urgent'].map((priority) => [
      priority,
      `supportCases.priorities.${priority}`,
    ]),
  ),
  category: Object.fromEntries(
    [
      'billing_dispute',
      'charging_failure',
      'connector_damage',
      'account_issue',
      'payment_problem',
      'reservation_issue',
      'general_inquiry',
    ].map((category) => [category, `supportCases.categories.${category}`]),
  ),
  recipient: { fleet: 'audit.entities.fleet', member: 'audit.entities.driver' },
  payoutAccountStatus: Object.fromEntries(
    ['onboarding', 'action_required', 'pending', 'active', 'disabled'].map((status) => [
      status,
      `payments.payoutAccountStatus.${status}`,
    ]),
  ),
};

/** The stored functions of a Local Controller (`AuthorizationCache,Proxy`) as its page names them. */
export function controllerFunctionNames(t: TFunction, value: string): string {
  const names = parseLocalControllerFunctions(value).map((fn) =>
    t(`localControllers.functions.names.${fn}`),
  );
  return names.length > 0 ? names.join(', ') : value;
}

/** A stored choice as its form shows it (`parking_lot` -> Parking Lot), else null. */
export function auditChoiceLabel(t: TFunction, key: string, value: unknown): string | null {
  if (typeof value === 'boolean') return t(value ? 'common.yes' : 'common.no');
  if (typeof value !== 'string') return null;
  const field = key.slice(key.lastIndexOf('.') + 1);
  if (field === 'stationMessageLanguage') {
    return (LANGUAGE_NAMES as Record<string, string>)[value] ?? null;
  }
  if (key === 'status') return stateText(t, value);
  if (field === 'configuredFunctions') return controllerFunctionNames(t, value);
  const label = (CHOICES[key] ?? CHOICES[field])?.[value];
  return label != null ? t(label as never) : null;
}
