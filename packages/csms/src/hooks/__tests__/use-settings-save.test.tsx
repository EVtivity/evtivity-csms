// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), toast: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { fields?: string }) =>
      opts?.fields != null ? `${key}(${opts.fields})` : key,
  }),
}));
vi.mock('@/lib/api', () => ({ api: { get: h.get, put: h.put } }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));

import { useLoadedValues } from '../use-loaded-values';
import { useSettingsSave } from '../use-settings-save';

const PHONE = 'company.supportPhone';
const KEYWORDS = 'company.metaKeywords';
/** What the form loaded; `company.name` was never stored and shows its default. */
const LOADED = { [PHONE]: '1', [KEYWORDS]: 'EV' };
const base = {};

function open() {
  const client = new QueryClient();
  client.setQueryData(['settings'], LOADED);
  const { result } = renderHook(() => useSettingsSave(base), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return result.current;
}

beforeEach(() => {
  h.get.mockResolvedValue(LOADED);
  h.put.mockResolvedValue({});
});

afterEach(() => {
  vi.clearAllMocks();
});

const before = { [PHONE]: '1', [KEYWORDS]: 'EV', 'company.name': 'EVtivity' };

describe('useSettingsSave', () => {
  it('writes only the changed fields', async () => {
    await open()({ ...before, [KEYWORDS]: 'EV, OCPP' }, before);
    expect(h.put.mock.calls).toEqual([[`/v1/settings/${KEYWORDS}`, { value: 'EV, OCPP' }]]);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('writes nothing for an unchanged form', async () => {
    await open()(before, before);
    expect(h.get).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
  });

  it('keeps the change another person made to another field, and says so', async () => {
    h.get.mockResolvedValue({ ...LOADED, [PHONE]: '2' });
    await open()({ ...before, [KEYWORDS]: 'EV, OCPP' }, before);
    expect(h.put.mock.calls.map(([url]) => url as string)).toEqual([`/v1/settings/${KEYWORDS}`]);
    expect(h.toast).toHaveBeenCalledWith({
      title: 'settings.otherFieldsKept(settings.companySupportPhone)',
    });
  });

  it('saves nothing when another person changed the same field, until saved again', async () => {
    h.get.mockResolvedValue({ ...LOADED, [PHONE]: '2' });
    const save = open();
    const mine = { ...before, [PHONE]: '3', [KEYWORDS]: 'EV, OCPP' };
    await expect(save(mine, before)).rejects.toThrow(
      'settings.changedByOther(settings.companySupportPhone)',
    );
    expect(h.put).not.toHaveBeenCalled();
    await save(mine, before);
    expect(h.put).toHaveBeenCalledTimes(2);

    // Changed again meanwhile: told again.
    h.put.mockClear();
    h.get.mockResolvedValue({ ...LOADED, [PHONE]: '4' });
    await expect(save(mine, before)).rejects.toThrow('settings.changedByOther');
    expect(h.put).not.toHaveBeenCalled();
  });

  it('takes no own save for the change of another person, also as the API stored it', async () => {
    const save = open();
    h.put.mockResolvedValueOnce({ value: '94105' });
    await save({ ...before, [PHONE]: 94105 }, before);
    h.get.mockResolvedValue({ ...LOADED, [PHONE]: '94105' });
    await save({ ...before, [PHONE]: '3' }, before);
    expect(h.put).toHaveBeenCalledTimes(2);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('takes a value stored empty for no change when the page was opened by its address (E2)', async () => {
    // The form mounts before the settings arrive; its fields show the same empty defaults after.
    const client = new QueryClient();
    const { result, rerender } = renderHook(() => useSettingsSave(base), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    const stored = { [PHONE]: '', [KEYWORDS]: '' };
    client.setQueryData(['settings'], stored);
    rerender();
    h.get.mockResolvedValue(stored);
    const empty = { [PHONE]: '', [KEYWORDS]: '' };
    await result.current({ ...empty, [PHONE]: '3' }, empty);
    expect(h.put).toHaveBeenCalledTimes(1);
    expect(h.toast).not.toHaveBeenCalled();

    // A change another person made after that load is still told.
    h.put.mockClear();
    h.get.mockResolvedValue({ ...stored, [KEYWORDS]: 'EV' });
    await expect(result.current({ ...empty, [KEYWORDS]: 'x' }, empty)).rejects.toThrow(
      'settings.changedByOther',
    );
  });

  it('sends the extra body of a key with its value', async () => {
    await open()({ ...before, [PHONE]: '3' }, before, { [PHONE]: { proof: { code: '1' } } });
    expect(h.put).toHaveBeenCalledWith(`/v1/settings/${PHONE}`, {
      value: '3',
      proof: { code: '1' },
    });
  });
});

describe('useSettingsSave with a form that was read again', () => {
  it('still tells that another person changed the same field, and never writes back the others', async () => {
    const client = new QueryClient();
    client.setQueryData(['settings'], LOADED);
    const { result, rerender } = renderHook(
      ({ loaded }: { loaded: Record<string, string> }) => {
        const [values, setValues, , taken] = useLoadedValues(loaded);
        return { values, setValues, taken, save: useSettingsSave(taken) };
      },
      {
        initialProps: { loaded: LOADED },
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    act(() => {
      result.current.setValues((v) => ({ ...v, [PHONE]: '3' }));
    });
    const theirs = { [PHONE]: '2', [KEYWORDS]: 'theirs' };
    client.setQueryData(['settings'], theirs);
    h.get.mockResolvedValue(theirs);
    rerender({ loaded: theirs });
    expect(result.current.values).toEqual({ [PHONE]: '3', [KEYWORDS]: 'theirs' });
    const { values, taken, save } = result.current;
    await expect(save(values, taken)).rejects.toThrow(
      'settings.changedByOther(settings.companySupportPhone)',
    );
    expect(h.put).not.toHaveBeenCalled();
    await save(values, taken);
    expect(h.put.mock.calls).toEqual([[`/v1/settings/${PHONE}`, { value: '3' }]]);
  });
});
