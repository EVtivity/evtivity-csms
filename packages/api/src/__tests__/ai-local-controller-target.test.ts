// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** AI write tools never act on a Local Controller (security review AF-L1). */

import { describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

import { AI_TOOL_CATALOG } from '../services/ai/tools/catalog.js';
import { chatbotToolset } from '../services/ai/surfaces/toolsets.js';
import { checkOcppCommandVersion } from '../services/ai/tools/ocpp-command-check.js';
import { executeConfirmedToolCall, type ToolsetEntry } from '../services/ai/tools/execute.js';
import {
  LOCAL_CONTROLLER_TARGET_MODEL_TEXT,
  writeTargetsLocalController,
} from '../services/ai/tools/local-controller-target.js';
import { aiArgsHash } from '@evtivity/lib';

function tool(operationId: string) {
  const found = AI_TOOL_CATALOG.find((t) => t.operationId === operationId);
  if (found === undefined) throw new Error(`no tool ${operationId}`);
  return found;
}

function entry(operationId: string): ToolsetEntry {
  const t = tool(operationId);
  const found = chatbotToolset([t.category]).byName.get(t.name);
  if (found === undefined) throw new Error(`no chatbot tool ${operationId}`);
  return found;
}

const caller = {
  userId: 'usr_1',
  hasPermission: vi.fn(async () => true),
};

describe('writeTargetsLocalController (AF-L1)', () => {
  it('refuses an OCPP command tool aimed at a Local Controller', async () => {
    const stationKind = vi.fn(async () => 'local_controller');
    const result = await checkOcppCommandVersion(
      caller,
      { entry: entry('ocppv21_Reset'), args: { stationId: 'LC-1', type: 'Immediate' } },
      { stationKind, findStation: () => Promise.reject(new Error('not reached')) },
    );
    expect(result).toEqual({
      ok: false,
      refusal: { reason: 'unavailable', modelText: LOCAL_CONTROLLER_TARGET_MODEL_TEXT },
    });
    expect(stationKind).toHaveBeenCalledWith('stationId', 'LC-1');
  });

  it('refuses a station route write on a controller row and keeps reads and stations', async () => {
    const push = tool('pushStationConfiguration');
    const stationKind = vi.fn(async (_by: 'id' | 'stationId', value: string) =>
      value === 'sta_lc' ? 'local_controller' : 'station',
    );
    expect(await writeTargetsLocalController(push, { id: 'sta_lc' }, { stationKind })).toBe(true);
    expect(stationKind).toHaveBeenLastCalledWith('id', 'sta_lc');
    expect(await writeTargetsLocalController(push, { id: 'sta_1' }, { stationKind })).toBe(false);
    const read = AI_TOOL_CATALOG.find(
      (t) => t.method === 'GET' && t.pathTemplate.startsWith('/v1/stations/{id}'),
    );
    if (read === undefined) throw new Error('no station read tool');
    stationKind.mockClear();
    expect(await writeTargetsLocalController(read, { id: 'sta_lc' }, { stationKind })).toBe(false);
    expect(stationKind).not.toHaveBeenCalled();
  });

  it('refuses again at confirm time, before anything runs', async () => {
    const args = { stationId: 'LC-1', type: 'Immediate' };
    const result = await executeConfirmedToolCall(
      {} as FastifyInstance,
      { ...caller, authorization: 'Bearer t' },
      {
        operationId: 'ocppv21_Reset',
        args,
        argsHash: aiArgsHash(args),
        expiresAt: new Date(Date.now() + 60_000),
        via: { channel: 'proposal', proposalId: 'apr_000000000001', confirmedBy: 'usr_1' },
      },
      { stationKind: async () => 'local_controller' },
    );
    expect(result).toEqual({ kind: 'refused', reason: 'no_longer_available' });
  });
});
