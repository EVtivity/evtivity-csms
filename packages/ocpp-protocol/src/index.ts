// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// OCPP framing, error codes, the generated OCPP 1.6, 2.0.1 and 2.1 types,
// validators and action registries, the 1.6 charging profile translation and
// the station credential masking rule. No runtime dependency on any other
// EVtivity package, so the CSMS and the Local Controller share one copy.

export * from './protocol/message-types.js';
export * from './protocol/error-codes.js';

export * from './generated/v2_1/index.js';

export { ActionRegistry as ActionRegistry16 } from './generated/v1_6/registry.js';
export type { ActionName as ActionName16 } from './generated/v1_6/registry.js';

export { ActionRegistry as ActionRegistry201 } from './generated/v2_0_1/registry.js';
export type { ActionName as ActionName201 } from './generated/v2_0_1/registry.js';

export {
  mapClearChargingProfile16,
  mapGetCompositeSchedule16,
  mapGetCompositeScheduleResponse16,
  mapSetChargingProfile16,
} from './translate-16.js';

export {
  REDACTED,
  SECRET_FLAG_PREFIX,
  MAX_MASK_DEPTH,
  MAX_URL_SCAN_LENGTH,
  normalizeSecretName,
  isCredentialName,
  isSecretConfigEntry,
  isConfigValueKey,
  isConfigAttributeList,
  maskUrlPassword,
  holdsUrlPassword,
  urlPasswordUnmaskable,
  holdsUnmaskableUrlPassword,
  maskUrlPasswords,
  maskStationCredentials,
  holdsStationCredential,
} from './secret-config.js';
