// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const { refreshAccess, user } = vi.hoisted(() => ({
  refreshAccess: vi.fn(() => Promise.resolve()),
  user: { accessScope: 'fleets' },
}));
vi.mock('../auth', () => ({
  useAuth: { getState: () => ({ refreshAccess, accessScope: user.accessScope }) },
}));

import { ApiError } from '../api';
import { queryClient } from '../query';

describe('queryClient and Fleets turned off', () => {
  it('reads the feature flags again after a 403 FLEET_DISABLED answer, and only then', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const fail = (code: string) => () =>
      Promise.reject(new ApiError(403, { error: 'refused', code }));
    await queryClient
      .query({ queryKey: ['t', 'other'], queryFn: fail('FORBIDDEN'), retry: false })
      .catch(() => undefined);
    expect(invalidate).not.toHaveBeenCalled();
    await queryClient
      .query({ queryKey: ['t', 'fleets'], queryFn: fail('FLEET_DISABLED'), retry: false })
      .catch(() => undefined);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['settings', 'features'] });
  });

  it('reads the feature flags again when the SIM features are off, for a load and an action', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockClear();
    const fail = () =>
      Promise.reject(new ApiError(400, { error: 'off', code: 'SIM_FEATURE_DISABLED' }));
    await queryClient
      .query({ queryKey: ['t', 'sims'], queryFn: fail, retry: false })
      .catch(() => undefined);
    expect(invalidate).toHaveBeenCalledTimes(1);
    await queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: fail })
      .execute(undefined)
      .catch(() => undefined);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: ['settings', 'features'] });
  });

  it.each([
    'STATION_OFFLINE',
    'STATION_NOT_FOUND',
    'STATION_REPORTED_FIELD_LOCKED',
    'STATION_HAS_RECORDS',
  ])(
    'reads the station again after an action refused with %s, never after a load',
    async (code) => {
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockClear();
      const fail = () => Promise.reject(new ApiError(400, { error: 'refused', code }));
      await queryClient
        .query({ queryKey: ['t', code], queryFn: fail, retry: false })
        .catch(() => undefined);
      expect(invalidate).not.toHaveBeenCalled();
      await queryClient
        .getMutationCache()
        .build(queryClient, { mutationFn: fail })
        .execute(undefined)
        .catch(() => undefined);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stations'] });
    },
  );

  it('reads the page again after an action on something that is gone', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockClear();
    const fail = (status: number) => () =>
      Promise.reject(new ApiError(status, { error: 'refused', code: 'CONNECTOR_NOT_FOUND' }));
    const act = (status: number) =>
      queryClient
        .getMutationCache()
        .build(queryClient, { mutationFn: fail(status) })
        .execute(undefined)
        .catch(() => undefined);
    await act(400);
    expect(invalidate).not.toHaveBeenCalled();
    await act(404);
    expect(invalidate).toHaveBeenCalledWith();
  });

  it('reads the user access again after a 403 FLEET_USER_NO_FLEETS answer', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await queryClient
      .query({
        queryKey: ['t', 'no-fleets'],
        queryFn: () =>
          Promise.reject(new ApiError(403, { error: 'refused', code: 'FLEET_USER_NO_FLEETS' })),
        retry: false,
      })
      .catch(() => undefined);
    await vi.waitFor(() => {
      expect(refreshAccess).toHaveBeenCalled();
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('reads the access of a fleet user again when its fleet is gone, never of an operator', async () => {
    const fail = (key: string) =>
      queryClient
        .query({
          queryKey: ['t', key],
          queryFn: () =>
            Promise.reject(new ApiError(404, { error: 'gone', code: 'FLEET_NOT_FOUND' })),
          retry: false,
        })
        .catch(() => undefined);
    refreshAccess.mockClear();
    user.accessScope = 'sites';
    await fail('operator');
    await vi.dynamicImportSettled();
    expect(refreshAccess).not.toHaveBeenCalled();
    user.accessScope = 'fleets';
    await fail('fleet-user');
    await vi.waitFor(() => {
      expect(refreshAccess).toHaveBeenCalledTimes(1);
    });
  });
});
