// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ put: vi.fn(), toast: vi.fn() }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/api', () => ({ api: { put: h.put } }));
vi.mock('@/lib/error-message', () => ({ getErrorMessage: (err: Error) => err.message }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));

import { useSettingSwitch } from '../use-setting-switch';

type Options = Parameters<typeof useSettingSwitch>[0];

function open(initial: Options) {
  const client = new QueryClient();
  // The refetch after a save ends when the test says so.
  let resolveRefetch = (): void => undefined;
  let failRefetch = (): void => undefined;
  const refetch = new Promise<void>((resolve, reject) => {
    resolveRefetch = resolve;
    failRefetch = () => {
      reject(new Error('offline'));
    };
  });
  const invalidate = vi.spyOn(client, 'invalidateQueries').mockImplementation(() => refetch);
  const view = renderHook((options: Options) => useSettingSwitch(options), {
    initialProps: initial,
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const refetched = async (): Promise<void> => {
    await act(async () => {
      resolveRefetch();
      // Past the notifications of the query client, which it schedules.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const refetchFailed = async (): Promise<void> => {
    await act(async () => {
      failRefetch();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  return { ...view, invalidate, refetched, refetchFailed };
}

beforeEach(() => {
  h.put.mockResolvedValue({});
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useSettingSwitch', () => {
  it('saves at once, shows the new value and reads the settings again', async () => {
    const { result, invalidate } = open({
      stored: true,
      save: 'support.enabled',
      refresh: [['site-charging-plan']],
    });
    act(() => {
      result.current.change(false);
    });
    expect(result.current.checked).toBe(false);
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledTimes(2);
    });
    expect(h.put).toHaveBeenCalledWith('/v1/settings/support.enabled', { value: false });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['settings'] }, { throwOnError: true });
    expect(invalidate).toHaveBeenCalledWith(
      { queryKey: ['site-charging-plan'] },
      { throwOnError: true },
    );
    // Until the settings are read again it shows what was saved.
    expect(result.current.checked).toBe(false);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('puts the stored value back and says why when the save fails', async () => {
    h.put.mockRejectedValue(new Error('No permission'));
    const { result } = open({ stored: true, save: 'support.enabled' });
    act(() => {
      result.current.change(false);
    });
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith({ title: 'No permission', variant: 'destructive' });
    });
    expect(result.current.checked).toBe(true);
  });

  it('reads the settings again after a failed save, whose reply may only be lost', async () => {
    h.put.mockRejectedValue(new Error('Failed to fetch'));
    const { result, rerender, invalidate, refetched } = open({
      stored: true,
      save: 'support.enabled',
    });
    act(() => {
      result.current.change(false);
    });
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledTimes(1);
    });
    expect(result.current.checked).toBe(true);
    // The save had arrived.
    rerender({ stored: false, save: 'support.enabled' });
    await refetched();
    expect(result.current.checked).toBe(false);
  });

  it('shows what another person set back before the settings were read again', async () => {
    const { result, invalidate, refetched } = open({ stored: true, save: 'support.enabled' });
    act(() => {
      result.current.change(false);
    });
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledTimes(1);
    });
    expect(result.current.checked).toBe(false);
    // Read again: still the value from before, so the loaded settings do not change.
    await refetched();
    await waitFor(() => {
      expect(result.current.checked).toBe(true);
    });
  });

  it('keeps the saved value when the settings cannot be read again', async () => {
    const { result, invalidate, refetchFailed } = open({ stored: true, save: 'support.enabled' });
    act(() => {
      result.current.change(false);
    });
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledTimes(1);
    });
    await refetchFailed();
    expect(result.current.checked).toBe(false);
  });

  it('follows the stored value after its own save', async () => {
    const { result, rerender } = open({ stored: true, save: 'support.enabled' });
    act(() => {
      result.current.change(false);
    });
    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });
    rerender({ stored: false, save: 'support.enabled' });
    expect(result.current.checked).toBe(false);
    // Another person turned it on again.
    rerender({ stored: true, save: 'support.enabled' });
    expect(result.current.checked).toBe(true);
  });

  it('saves through its own route', async () => {
    const save = vi.fn(() => Promise.resolve());
    const { result } = open({ stored: false, save });
    act(() => {
      result.current.change(true);
    });
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith(true);
    });
    expect(h.put).not.toHaveBeenCalled();
  });
});
