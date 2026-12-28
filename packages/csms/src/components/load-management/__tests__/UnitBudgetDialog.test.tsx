// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { UnitBudgetDialog } from '../UnitBudgetDialog';
import type { UnitBudgetUnit } from '../unit-budget-types';

// The viewer may use the write controls these tests drive.
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({ permissions: ['loadManagement:write'] }),
}));

const URL = '/v1/sites/sit_u/stations/sta_u/units/unt_1/load-budget';

const AC_UNIT: UnitBudgetUnit = {
  unitId: 'unt_1',
  name: 'Box 1',
  evseNumbers: [1, 2],
  chargingKind: 'ac',
  budget: null,
};

function renderDialog(
  unit: UnitBudgetUnit,
  defaultPhases: number | null = 3,
): { onClose: ReturnType<typeof vi.fn> } {
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UnitBudgetDialog
        siteId="sit_u"
        stationId="sta_u"
        unit={unit}
        defaultPhases={defaultPhases}
        open
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onClose };
}

const save = () => fireEvent.click(screen.getByRole('button', { name: /common\.save/ }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('UnitBudgetDialog', () => {
  it('keeps its buttons in view and scrolls only the fields', () => {
    renderDialog({
      ...AC_UNIT,
      budget: { kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    });
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-h-[90dvh]');
    const body = dialog.querySelector('[data-dialog-body]');
    expect(body).not.toBeNull();
    expect(body?.contains(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'))).toBe(true);
    expect(body?.contains(screen.getByRole('button', { name: /common\.save/ }))).toBe(false);
  });

  it('offers a DC budget for a box whose AC budget is older than its DC connectors', () => {
    renderDialog({
      ...AC_UNIT,
      chargingKind: 'dc',
      budget: { kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    });
    expect(screen.getByLabelText<HTMLSelectElement>('loadManagement.unitBudgetKind').value).toBe(
      'dc',
    );
    expect(screen.getByLabelText('loadManagement.unitBudgetMaxPower')).toBeTruthy();
  });

  it('says when to select one phase', () => {
    renderDialog(AC_UNIT);
    expect(screen.getByText('loadManagement.unitBudgetPhasesHint')).toBeTruthy();
  });

  it('describes the value as a fuse rating held to 80 percent', () => {
    renderDialog(AC_UNIT);
    const input = screen.getByLabelText('loadManagement.unitBudgetMaxCurrent');
    expect(input.getAttribute('aria-describedby')).toBe('unit-budget-current-hint');
    expect(screen.getByText('loadManagement.unitBudgetFuseHint').id).toBe(
      'unit-budget-current-hint',
    );
  });

  it('stores an AC budget with the circuit phases and closes', async () => {
    apiMock.put.mockResolvedValue({});
    const { onClose } = renderDialog(AC_UNIT);
    expect(screen.getByLabelText<HTMLSelectElement>('loadManagement.unitBudgetKind').disabled).toBe(
      true,
    );
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'), {
      target: { value: '32' },
    });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(URL, {
        kind: 'ac',
        maxCurrentA: 32,
        continuousLoadPercent: null,
      });
    });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
    // Said as in the panel, circuit, transformer, load and battery forms.
    expect(toastMock).toHaveBeenCalledWith({ variant: 'success', title: 'common.saved' });
  });

  it('sends the phases picked', async () => {
    apiMock.put.mockResolvedValue({});
    renderDialog(AC_UNIT);
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'), {
      target: { value: '16' },
    });
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetPhases'), {
      target: { value: '1' },
    });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(URL, {
        kind: 'ac',
        maxCurrentA: 16,
        phases: 1,
        continuousLoadPercent: null,
      });
    });
  });

  it.each(['5', '7.4', '1000.5', ''])('refuses %j A before any request', (value) => {
    renderDialog(AC_UNIT);
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'), {
      target: { value },
    });
    save();
    expect(screen.getByRole('alert').textContent).toBe('loadManagement.unitBudgetCurrentRange');
    expect(apiMock.put).not.toHaveBeenCalled();
  });

  it('asks for the phases of a station on no circuit', () => {
    renderDialog(AC_UNIT, null);
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'), {
      target: { value: '32' },
    });
    save();
    expect(screen.getByRole('alert').textContent).toBe('loadManagement.unitBudgetPhasesRequired');
    expect(apiMock.put).not.toHaveBeenCalled();
  });

  it('stores a DC budget in kW', async () => {
    apiMock.put.mockResolvedValue({});
    renderDialog({ ...AC_UNIT, chargingKind: 'dc' });
    expect(screen.queryByLabelText('loadManagement.unitBudgetMaxCurrent')).toBeNull();
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxPower'), {
      target: { value: '150' },
    });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(URL, {
        kind: 'dc',
        maxPowerKw: 150,
        continuousLoadPercent: null,
      });
    });
  });

  it('shows a stored Continuous Load (%) with its help text and sends the edited field only', async () => {
    apiMock.put.mockResolvedValue({});
    renderDialog({
      ...AC_UNIT,
      budget: {
        kind: 'ac',
        maxCurrentA: 32,
        phases: 3,
        maxPowerKw: null,
        continuousLoadPercent: 100,
      },
    });
    const field = screen.getByLabelText<HTMLInputElement>('loadManagement.continuousLoad');
    expect(field.value).toBe('100');
    expect(field.getAttribute('aria-describedby')).toContain('unit-budget-continuous-load-help');
    expect(screen.getByText('loadManagement.continuousLoadHelp')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'), {
      target: { value: '40' },
    });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(URL, { maxCurrentA: 40 });
    });
  });

  it.each(['49', '101', '80.5'])(
    'refuses a Continuous Load (%%) of %s before any request',
    (value) => {
      renderDialog(AC_UNIT);
      fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'), {
        target: { value: '32' },
      });
      fireEvent.change(screen.getByLabelText('loadManagement.continuousLoad'), {
        target: { value },
      });
      save();
      expect(screen.getByText('loadManagement.continuousLoadInvalid')).toBeTruthy();
      expect(apiMock.put).not.toHaveBeenCalled();
    },
  );

  it('sends an emptied field as null, the site country default', async () => {
    apiMock.put.mockResolvedValue({});
    renderDialog({
      ...AC_UNIT,
      budget: {
        kind: 'ac',
        maxCurrentA: 32,
        phases: 3,
        maxPowerKw: null,
        continuousLoadPercent: 90,
      },
    });
    fireEvent.change(screen.getByLabelText('loadManagement.continuousLoad'), {
      target: { value: '' },
    });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(URL, { continuousLoadPercent: null });
    });
  });

  it('asks for the circuit phases again with null', async () => {
    apiMock.put.mockResolvedValue({});
    renderDialog({
      ...AC_UNIT,
      budget: { kind: 'ac', maxCurrentA: 32, phases: 1, maxPowerKw: null },
    });
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetPhases'), {
      target: { value: '' },
    });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(URL, { phases: null });
    });
  });

  it('sends the whole limit when the connectors ask for the other kind', async () => {
    apiMock.put.mockResolvedValue({});
    renderDialog({
      ...AC_UNIT,
      chargingKind: 'dc',
      budget: { kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    });
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxPower'), {
      target: { value: '50' },
    });
    save();
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith(URL, {
        kind: 'dc',
        maxPowerKw: 50,
        continuousLoadPercent: null,
      });
    });
  });

  it('calls the rating of a DC unit a power rating, not a fuse', () => {
    renderDialog({
      ...AC_UNIT,
      chargingKind: 'dc',
      budget: { kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 100 },
    });
    expect(screen.getByText('loadManagement.unitBudgetDescriptionPower')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'loadManagement.unitBudgetRemovePower' }),
    ).toBeTruthy();
  });

  it('removes an existing budget', async () => {
    apiMock.delete.mockResolvedValue({ removed: true });
    const { onClose } = renderDialog({
      ...AC_UNIT,
      budget: { kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    });
    expect(
      screen.getByLabelText<HTMLInputElement>('loadManagement.unitBudgetMaxCurrent').value,
    ).toBe('32');
    fireEvent.click(screen.getByRole('button', { name: /loadManagement\.unitBudgetRemove/ }));
    await waitFor(() => {
      expect(apiMock.delete).toHaveBeenCalledWith(URL);
    });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('shows a refusal of the API and stays open', async () => {
    apiMock.put.mockRejectedValue(
      new ApiError(400, { error: 'mismatch', code: 'UNIT_LOAD_BUDGET_KIND_MISMATCH' }),
    );
    const { onClose } = renderDialog({ ...AC_UNIT, chargingKind: null });
    fireEvent.change(screen.getByLabelText('loadManagement.unitBudgetMaxCurrent'), {
      target: { value: '32' },
    });
    save();
    // The test i18n has no catalog, so the message falls back to the API text.
    expect((await screen.findByRole('alert')).textContent).toBe('mismatch');
    expect(onClose).not.toHaveBeenCalled();
  });
});
