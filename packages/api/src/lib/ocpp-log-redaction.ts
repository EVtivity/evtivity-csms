// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import { tryParseJson } from '@evtivity/lib';
import { MAX_MASK_DEPTH, REDACTED } from '@evtivity/ocpp-protocol/secret-config';
import { requestHasPermission } from '../middleware/rbac.js';

/**
 * What a reader of raw OCPP message payloads may not see (security case 753):
 * RFID card and contract identifiers need `tokens:read`, session costs, prices
 * and tariffs need `sessions:read`. Every route that returns a stored OCPP
 * payload (station OCPP log, site OCPP messages, reservation commands) applies
 * `redactOcppPayload` with these flags, so the raw log never bypasses the
 * permission of the dedicated route (the local auth list, the session lists).
 */
export interface OcppPayloadRedaction {
  /** Mask idToken, idTag and the other card and contract identifiers. */
  tokens: boolean;
  /** Mask session costs, prices, tariffs and settlement data. */
  costs: boolean;
}

export const NO_OCPP_REDACTION: OcppPayloadRedaction = { tokens: false, costs: false };

/**
 * The redaction for the request's effective permissions (API key scope and
 * the role ceiling apply, `requestHasPermission`).
 */
export async function ocppPayloadRedaction(request: FastifyRequest): Promise<OcppPayloadRedaction> {
  const [tokens, sessions] = await Promise.all([
    requestHasPermission(request, 'tokens:read'),
    requestHasPermission(request, 'sessions:read'),
  ]);
  return { tokens: !tokens, costs: !sessions };
}

/**
 * Keys whose string value (or array of strings) is a card or contract
 * identifier, from the OCPP 1.6 and 2.1 schemas: 1.6 `idTag` and `parentIdTag`
 * (Authorize, Start/StopTransaction, RemoteStartTransaction, ReserveNow,
 * SendLocalList, the idTagInfo of the replies); 2.1 IdTokenType `idToken` and
 * `additionalIdToken` (under `idToken` and `groupIdToken` of Authorize,
 * TransactionEvent, RequestStartTransaction, ReserveNow, SendLocalList,
 * CustomerInformation, BatterySwap, RequestBatterySwap and the idTokenInfo of
 * the replies), CustomerInformation `customerIdentifier`, GetTariffs
 * `idTokens`, Get15118EVCertificate `prioritizedEMAIDs`, `exiRequest` and
 * `exiResponse` (the contract certificate exchange). Vendor and free-form
 * fields are masked whole (`OPAQUE_KEYS`).
 */
const TOKEN_KEYS = new Set([
  'idTag',
  'parentIdTag',
  'idToken',
  'additionalIdToken',
  'customerIdentifier',
  'idTokens',
  'prioritizedEMAIDs',
  'exiRequest',
  'exiResponse',
]);

/**
 * Keys masked by action, where the key name alone is too generic: the
 * contract certificate chain of a 2.1 Authorize.
 */
const TOKEN_KEYS_BY_ACTION: Readonly<Record<string, ReadonlySet<string>>> = {
  Authorize: new Set(['certificate']),
};

/**
 * Vendor and free-form fields, masked whole while any redaction applies:
 * their content has no schema, so a card value, a price or a JSON string
 * holding either cannot be told apart. `customData` (every 2.x message) and
 * `data` (1.6, 2.0.1 and 2.1 DataTransfer and its reply, the PricingDisplay
 * messages among them, and NotifyCustomerInformation). Never parsed, so the
 * mask cannot read a value differently from the station.
 */
const OPAQUE_KEYS = new Set(['customData', 'data']);

/** Actions whose `data` is structured telemetry, not free-form (2.1 periodic event streams). */
const STRUCTURED_DATA_ACTIONS = new Set(['NotifyPeriodicEventStream']);

/**
 * Keys whose whole value is a session cost, price or tariff, from the OCPP
 * 2.1 schemas: TransactionEvent `costDetails`, TransactionEvent reply and
 * CostUpdated `totalCost`, transaction limit `maxCost`, the `tariff` of the
 * Authorize reply, ChangeTransactionTariff and SetDefaultTariff, and the
 * NotifySettlement payment fields, and the text of every MessageContentType
 * (`content`: SetDisplayMessage and NotifyDisplayMessages messages and their
 * extras, the idTokenInfo `personalMessage` and the TransactionEvent reply
 * `updatedPersonalMessage` and its extras, 2.0.1 and 2.1), which carries
 * running cost and price text. OCPP 1.6 carries no cost field; its price
 * messages travel in DataTransfer `data` (`OPAQUE_KEYS`).
 */
const COST_KEYS = new Set([
  'content',
  'costDetails',
  'totalCost',
  'maxCost',
  'tariff',
  'settlementAmount',
  'pspRef',
  'receiptId',
  'receiptUrl',
]);

function maskIdentifier(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return value === '' ? value : REDACTED;
  if (Array.isArray(value)) {
    return depth >= MAX_MASK_DEPTH ? REDACTED : value.map((v) => maskIdentifier(v, depth + 1));
  }
  // An object (IdTokenType, groupIdToken): its own identifier keys are masked
  // by the walk, its type and other fields stay for debugging.
  return value;
}

type Sensitivity = 'tokens' | 'costs';

/**
 * Station configuration variables whose value is a card identifier or price
 * text, the one list for every configuration message. OCPP 2.0.1 and 2.1
 * (component.variable, appendix dm_components_vars): AuthCtrlr
 * MasterPassGroupId (a group idToken) and the TariffCostCtrlr fallback
 * messages (per language instance). OCPP 1.6 (configuration key): the OCA
 * California Pricing whitepaper's DefaultPriceText (v3.1, with or without a
 * language suffix) and DefaultPrice (its v3.0 name). The 1.6 local list keys
 * hold switches and sizes, no card value. A name not on the list stays.
 * OCPP names are case-insensitive, so the keys are lowercase and every lookup
 * lowercases the name. A 2.x variable matches by its name alone, whatever
 * the component (vendor components and instances), so the component part
 * only documents where the standard puts it.
 */
const SENSITIVE_VARIABLES: Readonly<Record<string, Sensitivity>> = {
  'authctrlr.masterpassgroupid': 'tokens',
  'tariffcostctrlr.tarifffallbackmessage': 'costs',
  'tariffcostctrlr.totalcostfallbackmessage': 'costs',
  'tariffcostctrlr.offlinetarifffallbackmessage': 'costs',
};
const SENSITIVE_VARIABLE_NAMES: ReadonlyMap<string, Sensitivity> = new Map(
  Object.entries(SENSITIVE_VARIABLES).map(([name, kind]) => [name.split('.')[1] ?? name, kind]),
);
const SENSITIVE_16_KEYS: Readonly<Record<string, Sensitivity>> = {
  defaultprice: 'costs',
  defaultpricetext: 'costs',
};

/** The value fields of NotifyReport, GetVariables, SetVariables and NotifyEvent entries. */
const VARIABLE_VALUE_KEYS = new Set(['attributeValue', 'actualValue']);

function nameOf(value: unknown): string | null {
  const name = (value as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : null;
}

/** How sensitive a configuration entry's value is, or null for any other object. */
function variableSensitivity(node: Record<string, unknown>): Sensitivity | null {
  const component = nameOf(node['component']);
  const variable = nameOf(node['variable']);
  if (component != null && variable != null) {
    return SENSITIVE_VARIABLE_NAMES.get(variable.toLowerCase()) ?? null;
  }
  const key = node['key'];
  if (typeof key !== 'string' || !('value' in node)) return null;
  // 1.6 keys may carry a language suffix (DefaultPriceText,de).
  const base = (key.split(/[,.]/, 1)[0] ?? key).toLowerCase();
  return SENSITIVE_16_KEYS[base] ?? null;
}

/** The entry with its configuration value masked: the value keys, `value` and each variableAttribute value. */
function maskVariableValue(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...node };
  for (const key of VARIABLE_VALUE_KEYS) if (out[key] != null) out[key] = REDACTED;
  if (out['value'] != null) out['value'] = REDACTED;
  const attributes = out['variableAttribute'];
  if (Array.isArray(attributes)) {
    out['variableAttribute'] = attributes.map((a: unknown) =>
      a != null && typeof a === 'object' && (a as { value?: unknown }).value != null
        ? { ...(a as Record<string, unknown>), value: REDACTED }
        : a,
    );
  }
  return out;
}

interface RedactContext {
  flags: OcppPayloadRedaction;
  actionKeys: ReadonlySet<string> | undefined;
  opaqueKeys: ReadonlySet<string>;
}

function redactNode(value: unknown, ctx: RedactContext, depth: number): unknown {
  if (value == null || typeof value !== 'object') return value;
  if (depth >= MAX_MASK_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactNode(v, ctx, depth + 1));
  const { flags, actionKeys } = ctx;
  let node = value as Record<string, unknown>;
  const sensitivity = variableSensitivity(node);
  if (sensitivity != null && flags[sensitivity]) node = maskVariableValue(node);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node)) {
    if (ctx.opaqueKeys.has(key) && child != null) {
      out[key] = REDACTED;
      continue;
    }
    if (flags.costs && COST_KEYS.has(key)) {
      out[key] = REDACTED;
      continue;
    }
    if (flags.tokens && actionKeys?.has(key) === true) {
      out[key] = REDACTED;
      continue;
    }
    const masked = flags.tokens && TOKEN_KEYS.has(key) ? maskIdentifier(child, depth + 1) : child;
    out[key] = redactNode(masked, ctx, depth + 1);
  }
  return out;
}

/**
 * The payload with the identifiers and costs the reader may not see replaced
 * by `[redacted]`. `action` is the logged OCPP action (null on a reply row).
 * A payload stored as a JSON string is parsed, redacted and serialized again;
 * any other string is masked whole while a redaction applies (fail closed).
 * Never mutates `payload`.
 */
export function redactOcppPayload(
  payload: unknown,
  action: string | null,
  flags: OcppPayloadRedaction,
): unknown {
  if (!flags.tokens && !flags.costs) return payload;
  const ctx: RedactContext = {
    flags,
    actionKeys: action != null ? TOKEN_KEYS_BY_ACTION[action] : undefined,
    opaqueKeys:
      action != null && STRUCTURED_DATA_ACTIONS.has(action) ? new Set(['customData']) : OPAQUE_KEYS,
  };
  if (typeof payload === 'string') {
    const parsed = tryParseJson(payload);
    if (parsed == null || typeof parsed !== 'object') return REDACTED;
    return JSON.stringify(redactNode(parsed, ctx, 0));
  }
  return redactNode(payload, ctx, 0);
}
