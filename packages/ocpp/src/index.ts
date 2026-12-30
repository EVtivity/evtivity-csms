// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export { OcppServer } from './server/ocpp-server.js';
export type { OcppServerOptions } from './server/ocpp-server.js';
export { CommandDispatcher } from './server/command-dispatcher.js';
export { CommandListener } from './server/command-listener.js';
export { databaseNow } from './lib/database-time.js';
export { registerProjections } from './server/event-projections.js';
export { subscribeOcppEventSettingsInvalidation } from './server/notification-dispatcher.js';
export { ConnectionManager } from './server/connection-manager.js';
export {
  CommandQueueTimeoutError,
  CommandTimeoutError,
  MessageCorrelator,
} from './server/message-correlator.js';
export { MessageRouter } from './server/message-router.js';
export type { ActionHandlerFn } from './server/message-router.js';
export { MiddlewarePipeline } from './server/middleware/pipeline.js';
export { localControllerCertificateMatch } from './server/middleware/authenticate.js';
export { syncLocalControllerAfterBoot } from './server/local-controller.js';
export type { HandlerContext, Middleware, NextFunction } from './server/middleware/pipeline.js';
export { createSessionState } from './server/session-state.js';
export type { SessionState } from './server/session-state.js';

export {
  addCpoSubCas,
  hasCpoSubCas,
  createLocalContractCa,
  describeLocalContractCa,
  parseLocalContractCa,
  type LocalContractCa,
} from './services/pki/local-contract-ca.js';
export {
  LC_CERTIFICATE_CUSTOM_DATA,
  isLcCertificateRequest,
  lcCsrProblem,
  lcSignedChainProblem,
} from './services/pki/lc-certificate.js';
export {
  checkUploadedLcOperatorCa,
  describeLcOperatorCa,
  generateLcOperatorCa,
  isUnderDnsSuffix,
  lcDnsSuffixProblem,
  lcOperatorCaBundleProblem,
  parseLcOperatorCa,
  readLcOperatorCa,
  signLcCsrWithOperatorCa,
  type LcOperatorCa,
  type LcOperatorCaInfo,
} from './services/pki/lc-operator-ca.js';
export { generateChargerCa, MAX_ORGANIZATION_LENGTH } from './services/pki/charger-ca.js';
export {
  CHARGER_CA_PROBLEMS,
  checkImportedChargerCa,
  type ChargerCaProblem,
  type ImportedChargerCa,
} from './services/pki/charger-ca-import.js';
export {
  acceptHandSignedCertificate,
  HAND_SIGN_PROBLEMS,
  type HandSignProblem,
} from './services/pki/charger-hand-sign.js';
export {
  csrSubject,
  sendSignedCertificate,
  type SendSignedCertificateResult,
} from './services/pki/station-certificate-signing.js';
export { autoSignLcCertificate, type LcAutoSignOutcome } from './services/pki/lc-auto-sign.js';
export {
  applyFirmwarePublicationStatus,
  publishFirmwareCommandOutcome,
  type FirmwarePublicationDeps,
} from './server/firmware-publication.js';
