// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { holdsPrivateKey } from '@evtivity/lib/pem';
import { storedRecipientOf } from '@evtivity/lib/recipient-address';
import {
  maskStationCredentials,
  urlPasswordUnmaskable,
} from '@evtivity/ocpp-protocol/secret-config';

export const REDACTED = '[REDACTED]';

/**
 * Field names that carry secret material, matched case-insensitively so a new
 * credential field (`webhookSecret`, `hubjectClientSecret`, `secretAccessKey`,
 * `apiKey`, `partnerRegistrationToken`, the Adyen `hmacKey`) is redacted by its name alone,
 * without an allow-list to keep in sync.
 */
const SECRET_NAME_PATTERN = /password|secret|api_?key|private_?key|access_?key|hmac|enc$/i;

/** Bearer-style tokens (`token`, `refreshToken`, `mfaToken`, `rawToken`, ...). */
const TOKEN_NAME_PATTERN = /(^|[a-z])token$/i;

/**
 * Token-named fields that are identifiers, not credentials: the OCPP idToken
 * is the RFID/eMAID shown across the operator UI and in the authorize log.
 */
const NON_SECRET_TOKEN_NAMES = new Set(['idToken']);

/**
 * One-time codes, MFA recovery codes, certificates (PEM bodies may carry private keys) and
 * WebAuthn responses (`credential`: a passkey registration or assertion, with the fields
 * inside it in case one is sent elsewhere).
 */
const SECRET_EXACT_NAMES = new Set([
  'code',
  'recoveryCode',
  'recoveryCodes',
  'certificate',
  'certificates',
  'certificateChain',
  'signedCertificateChain',
  'cert',
  'clientCert',
  'caCert',
  'credential',
  'clientDataJSON',
  'attestationObject',
  'authenticatorData',
  'userHandle',
  // The key of a guest start opens the guest's session, like its token.
  'startKey',
  // A SIM's subscriber identity: kept out of every stored log, as out of the audit.
  'imsi',
  // The SAML reply of the SSO callback holds the user's email and attributes, and the
  // RelayState its sign-in state.
  'SAMLResponse',
  'RelayState',
]);

/** Recipients of notifications and the field beside each that names its channel. */
const RECIPIENT_CHANNELS: ReadonlyMap<string, string> = new Map([
  ['recipient', 'channel'],
  ['notifyRecipient', 'notifyChannel'],
]);

const MAX_DEPTH = 8;

function isSecretName(name: string): boolean {
  if (SECRET_EXACT_NAMES.has(name)) return true;
  if (SECRET_NAME_PATTERN.test(name)) return true;
  return TOKEN_NAME_PATTERN.test(name) && !NON_SECRET_TOKEN_NAMES.has(name);
}

/** `walt@example.com` as `w***@example.com`: enough to follow a support case. */
export function maskEmailAddress(value: string): string {
  const at = value.lastIndexOf('@');
  return at < 1 ? '***' : `${value.slice(0, 1)}***${value.slice(at)}`;
}

/** The email address fields of a driver or guest request, masked at any depth. */
const EMAIL_NAMES = new Set(['email', 'guestemail', 'newemail', 'recipientemail']);

function maskEmails(value: unknown, depth: number): unknown {
  if (value == null || typeof value !== 'object' || depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => maskEmails(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] =
      typeof v === 'string' && EMAIL_NAMES.has(k.toLowerCase())
        ? maskEmailAddress(v)
        : maskEmails(v, depth + 1);
  }
  return out;
}

function redact(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (typeof value === 'string') return holdsPrivateKey(value) ? REDACTED : value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value == null || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    const channelField = RECIPIENT_CHANNELS.get(k);
    if (isSecretName(k)) out[k] = REDACTED;
    else if (channelField != null && typeof v === 'string') {
      // Of the address of a web call only the host is logged, also when the request leaves the
      // channel out (it keeps the stored one).
      const channel = record[channelField];
      out[k] = storedRecipientOf(typeof channel === 'string' ? channel : null, v);
    } else out[k] = redact(v, depth + 1);
  }
  return out;
}

function dropUnmaskableUrls(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return urlPasswordUnmaskable(value) ? REDACTED : value;
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => dropUnmaskableUrls(v, depth + 1));
  if (value == null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = dropUnmaskableUrls(v, depth + 1);
  }
  return out;
}

/**
 * The rows or the text of an import file become their size, on every route: they hold RFID card
 * numbers, ICCIDs, vehicles, addresses and email addresses, thousands in one request.
 */
function sizeOfImport(body: Record<string, unknown>): Record<string, unknown> {
  const { rows, csv } = body;
  const out = { ...body };
  if (Array.isArray(rows)) out['rows'] = rows.length;
  if (typeof csv === 'string') {
    delete out['csv'];
    out['csvBytes'] = Buffer.byteLength(csv, 'utf8');
    out['csvRows'] = csv.split(/\r?\n/).filter((line) => line.trim() !== '').length;
  }
  return out;
}

/**
 * The request body as stored in the access log, with secret fields replaced
 * by `[REDACTED]` at any depth. On `/v1/settings/<key>` the `value` is
 * redacted too: the key name alone says what changed, and a `*Enc` value is
 * plaintext on the wire (encrypted only at rest, Principle 12). Of an import
 * file only the size stays, whatever the path (`sizeOfImport`).
 */
export function redactAccessLogBody(
  path: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  // A station password in an OCPP command body (SetVariables BasicAuthPassword,
  // ChangeConfiguration AuthorizationKey) sits under a value field, not a
  // secret name: the shared station credential rule masks it first.
  // A URL password the masker cannot show masked (a space, a control, or a raw
  // `/`, `?` or `#` in the userinfo) is refused by the routes, but the body of
  // the refused request is still logged: it is stored as the marker whole.
  const redacted = redact(maskStationCredentials(dropUnmaskableUrls(sizeOfImport(body), 0)), 0);
  // Drivers and guests: their email addresses are personal data the log does not need.
  const sanitized = (path.startsWith('/v1/portal/') ? maskEmails(redacted, 0) : redacted) as Record<
    string,
    unknown
  >;
  if (path.startsWith('/v1/settings/') && 'value' in sanitized) {
    sanitized['value'] = REDACTED;
  }
  return sanitized;
}

/**
 * Marks a client-reported entry whose metadata went through
 * `redactClientLogMetadata`. The release migration removes the `body` of older
 * client entries without it.
 */
export const CLIENT_BODY_REDACTED = 'bodyRedacted';

/**
 * The metadata a CSMS or portal client reports for its own action log entry
 * (`POST /v1/access-logs`, `POST /v1/portal/access-logs`), stored by the API
 * log rules: secret fields at any depth, and the reported `body` with the rules
 * of the reported `path` (the `value` of a `/v1/settings/<key>` write).
 */
export function redactClientLogMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const reported = metadata ?? {};
  // The whole metadata by the path-free rules (names, station credentials, URL passwords).
  const sanitized = redactAccessLogBody('', reported);
  const body = reported['body'];
  if (body != null && typeof body === 'object' && !Array.isArray(body)) {
    const raw = body as Record<string, unknown>;
    const out = redactAccessLogBody(normalizeClientPath(reported['path']), raw);
    // The reported path is free text, so the path rules above may not match it
    // (a real id, a trailing slash, another case, encoded characters). Fail
    // closed: whatever the path, a settings `value` is never kept from a client body.
    if ('value' in raw) out['value'] = REDACTED;
    sanitized['body'] = out;
  }
  sanitized[CLIENT_BODY_REDACTED] = true;
  return sanitized;
}

/** The reported path without query or fragment, decoded, lower case, no trailing slash. */
function normalizeClientPath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '';
  let path = rawPath.split(/[?#]/)[0] ?? '';
  try {
    path = decodeURIComponent(path);
  } catch {
    // fail-open: a malformed escape keeps the raw text; the fail-closed body rules still apply.
  }
  return path.toLowerCase().replace(/\/+/g, '/').replace(/\/+$/, '');
}

/**
 * A stored row's metadata as `GET /v1/access-logs` returns it: the redaction runs again on
 * read, so a row an older release wrote (a rolling deploy, a name rule added later, a client
 * entry from before the release migration) never shows a secret. Client entries (`action`,
 * `portal`, `auth`) take the client rules; `api` rows the API log rules of their path.
 */
export function redactStoredLogMetadata(
  category: string,
  path: string | null,
  metadata: unknown,
): unknown {
  if (metadata == null || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return metadata;
  }
  const stored = metadata as Record<string, unknown>;
  if (category === 'api') return redactAccessLogBody(path ?? '', stored);
  const { [CLIENT_BODY_REDACTED]: mark, ...out } = redactClientLogMetadata(stored);
  return CLIENT_BODY_REDACTED in stored ? { ...out, [CLIENT_BODY_REDACTED]: mark } : out;
}
