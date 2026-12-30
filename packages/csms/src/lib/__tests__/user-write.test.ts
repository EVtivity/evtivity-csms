// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '../api';
import { explainUserRefusal } from '../user-write';

const NOT_FOUND = new ApiError(404, { code: 'USER_NOT_FOUND' });
const get = vi.spyOn(api, 'get');

async function refusal(path: string, err: unknown): Promise<unknown> {
  return explainUserRefusal(path)(err).catch((e: unknown) => e);
}

afterEach(() => {
  get.mockReset();
});

it.each(['/v1/users/usr_1', '/v1/users/usr_1/unlock'])(
  'says that a user the page still reads may not be changed: %s',
  async (path) => {
    get.mockResolvedValue({ id: 'usr_1' });
    expect(await refusal(path, NOT_FOUND)).toMatchObject({
      status: 404,
      body: { code: 'USER_NOT_CHANGEABLE' },
    });
    expect(get).toHaveBeenCalledWith('/v1/users/usr_1');
  },
);

it('keeps "not found" for a user who is gone or hidden', async () => {
  get.mockRejectedValue(NOT_FOUND);
  expect(await refusal('/v1/users/usr_1', NOT_FOUND)).toBe(NOT_FOUND);
});

it('leaves every other refusal and every other record alone', async () => {
  const wrong = new ApiError(400, { code: 'INVALID_PASSWORD' });
  expect(await refusal('/v1/users/usr_1/unlock', wrong)).toBe(wrong);
  expect(await refusal('/v1/drivers/drv_1/mfa/reset', NOT_FOUND)).toBe(NOT_FOUND);
  expect(get).not.toHaveBeenCalled();
});
