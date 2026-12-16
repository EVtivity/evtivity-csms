// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  getLocalControllerServeErrors,
  localControllerServePayload,
  localControllerServeValue,
} from '../LocalControllerServeFields';

const t = ((key: string) => key) as unknown as TFunction;
const MD5 = '0123456789abcdef0123456789abcdef';

describe('Serve From Local Controller fields', () => {
  it('needs a 32 character hexadecimal checksum only while serving', () => {
    expect(getLocalControllerServeErrors({ serve: false, checksum: '' }, t)).toEqual({});
    expect(getLocalControllerServeErrors({ serve: true, checksum: ' ' }, t)).toEqual({
      firmwareChecksum: 'validation.required',
    });
    expect(getLocalControllerServeErrors({ serve: true, checksum: 'abc' }, t)).toEqual({
      firmwareChecksum: 'firmwareCampaigns.invalidChecksum',
    });
    expect(getLocalControllerServeErrors({ serve: true, checksum: MD5 }, t)).toEqual({});
  });

  it('sends the checksum only while serving', () => {
    expect(localControllerServePayload({ serve: true, checksum: ` ${MD5} ` })).toEqual({
      serveFromLocalController: true,
      firmwareChecksum: MD5,
    });
    expect(localControllerServePayload({ serve: false, checksum: MD5 })).toEqual({
      serveFromLocalController: false,
    });
  });

  it('reads a stored campaign', () => {
    expect(
      localControllerServeValue({ serveFromLocalController: true, firmwareChecksum: MD5 }),
    ).toEqual({ serve: true, checksum: MD5 });
    expect(localControllerServeValue({})).toEqual({ serve: false, checksum: '' });
  });
});
