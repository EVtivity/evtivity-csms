// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** An OCPP version as people write it: "OCPP 2.1", not the WebSocket name "ocpp2.1". */
export function ocppVersionLabel(protocol: string | null | undefined): string | null {
  if (protocol == null || protocol === '') return null;
  return protocol.replace(/^ocpp\s*(?=\d)/i, 'OCPP ');
}
