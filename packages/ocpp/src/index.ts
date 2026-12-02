// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export { OcppServer } from './server/ocpp-server.js';
export type { OcppServerOptions } from './server/ocpp-server.js';
export { CommandDispatcher } from './server/command-dispatcher.js';
export { CommandListener } from './server/command-listener.js';
export { registerProjections } from './server/event-projections.js';
export { ConnectionManager } from './server/connection-manager.js';
export {
  CommandQueueTimeoutError,
  CommandTimeoutError,
  MessageCorrelator,
} from './server/message-correlator.js';
export { MessageRouter } from './server/message-router.js';
export type { ActionHandlerFn } from './server/message-router.js';
export { MiddlewarePipeline } from './server/middleware/pipeline.js';
export type { HandlerContext, Middleware, NextFunction } from './server/middleware/pipeline.js';
export { createSessionState } from './server/session-state.js';
export type { SessionState } from './server/session-state.js';

export * from './protocol/message-types.js';
export * from './protocol/error-codes.js';

export * from './generated/v2_1/index.js';

export { ActionRegistry as ActionRegistry16 } from './generated/v1_6/registry.js';
export type { ActionName as ActionName16 } from './generated/v1_6/registry.js';

export { ActionRegistry as ActionRegistry201 } from './generated/v2_0_1/registry.js';
export type { ActionName as ActionName201 } from './generated/v2_0_1/registry.js';

export {
  addCpoSubCas,
  hasCpoSubCas,
  createLocalContractCa,
  describeLocalContractCa,
  parseLocalContractCa,
  type LocalContractCa,
} from './services/pki/local-contract-ca.js';
