// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import {
  CUSTOM_SECURITY_EVENT_TYPES,
  SECURITY_EVENT_TYPES_16,
  SECURITY_EVENT_TYPES_2X,
  securityEventTypesFor,
} from '@evtivity/lib/security-severity';

/** The connection log events the Security Event Log lists (the API's CONNECTION_LOG_EVENTS). */
export const CONNECTION_EVENTS = [
  'auth_failed',
  'password_changed',
  'credentials_rotated',
  'security_profile_change_sent',
  'security_profile_upgraded',
  'simulator_self_healed',
  'simulator_conflict',
  'certificate_request_refused',
  'alternating_certificates',
  'connected',
  'disconnected',
] as const;

const CONNECTION_EVENT_SET: ReadonlySet<string> = new Set(CONNECTION_EVENTS);
const OCPP_EVENT_SET: ReadonlySet<string> = new Set([
  ...SECURITY_EVENT_TYPES_2X,
  ...SECURITY_EVENT_TYPES_16,
  ...CUSTOM_SECURITY_EVENT_TYPES,
]);

export function isConnectionEvent(event: string): boolean {
  return CONNECTION_EVENT_SET.has(event);
}

/** A vendor event name as title case words: `DoorSensorOpen` or `door_sensor_open`. */
function humanizeEventName(name: string): string {
  const words = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .trim();
  return words === '' ? name : words.replace(/(^|\s)\p{Ll}/gu, (start) => start.toUpperCase());
}

/**
 * The one label of a security log event: our connection events, the OCPP security
 * events (the labels of the Simulate tab), and a vendor event name split into words.
 */
export function securityEventLabel(t: TFunction, event: string): string {
  const defaultValue = humanizeEventName(event);
  if (isConnectionEvent(event)) return t(`stations.connectionEvents.${event}`, { defaultValue });
  // Only listed names are looked up: a vendor name can hold the separators of a key.
  if (OCPP_EVENT_SET.has(event)) return t(`simulate.securityEvents.${event}`, { defaultValue });
  return defaultValue;
}

export interface SecurityEventOption {
  /** The stored event name, which the API filters by. */
  value: string;
  label: string;
  /** The suggestion: the label, with the OCPP or vendor name of a station event. */
  text: string;
}

/** The events to suggest in the event filter; `seen` adds the vendor events already listed. */
export function securityEventOptions(
  t: TFunction,
  ocppProtocol: string | null,
  sources: { connection: boolean; security: boolean },
  seen: readonly string[],
): SecurityEventOption[] {
  const connection = sources.connection ? CONNECTION_EVENTS : [];
  const security = sources.security ? [...securityEventTypesFor(ocppProtocol), ...seen] : [];
  return [
    ...connection.map((value) => {
      const label = securityEventLabel(t, value);
      return { value, label, text: label };
    }),
    ...[...new Set(security)]
      .filter((value) => !isConnectionEvent(value))
      .map((value) => {
        const label = securityEventLabel(t, value);
        return { value, label, text: `${label} · ${value}` };
      }),
  ];
}

/** The stored event name for the filter text: a suggestion, a label or an event name in any case. */
export function resolveSecurityEvent(
  options: readonly SecurityEventOption[],
  input: string,
): string {
  const text = input.trim();
  const wanted = text.toLowerCase();
  const match = options.find((option) =>
    [option.text, option.label, option.value].some((name) => name.toLowerCase() === wanted),
  );
  return match?.value ?? text;
}
