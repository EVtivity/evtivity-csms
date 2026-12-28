// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Load Management tab reads its records again every 5 seconds: an open form keeps what the
// user typed when it gets a new object of the same record, and Save sends it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { useAuth } from '@/lib/auth';
import { CircuitForm } from '../CircuitForm';
import { EnergyAssetForm } from '../EnergyAssetForm';
import type { EnergyAssetItem, TransformerItem } from '../load-management-types';
import { PanelForm } from '../PanelForm';
import { TransformerForm } from '../TransformerForm';
import { UnitBudgetDialog } from '../UnitBudgetDialog';
import type { UnitBudgetUnit } from '../unit-budget-types';
import { UnmanagedLoadForm } from '../UnmanagedLoadForm';

const noop = { onClose: vi.fn(), onSaved: vi.fn() };

/** One read of the panel, circuit, transformer or unit: a new object, with its own live draw. */
const panel = (id: string, name: string, drawKw: number) => ({
  type: 'panel' as const,
  id,
  name,
  breakerRatingAmps: 200,
  voltageV: 230,
  phases: 3,
  maxContinuousKw: 110,
  safetyMarginKw: 2,
  oversubscriptionRatio: 1,
  currentDrawKw: drawKw,
  availableKw: 110 - drawKw,
  utilization: drawKw,
  circuits: [],
  childPanels: [],
  unmanagedLoads: [],
});
const circuit = (id: string, name: string, drawKw: number) => ({
  id,
  name,
  breakerRatingAmps: 63,
  maxContinuousKw: 34,
  currentDrawKw: drawKw,
  availableKw: 34 - drawKw,
  stations: [],
  unmanagedLoads: [],
});
const transformer = (
  id: string,
  name: string,
  drawKw: number,
  panelIds: string[] = [],
): TransformerItem =>
  ({
    id,
    siteId: 's',
    kind: 'service',
    name,
    ratedKva: 500,
    phases: 3,
    secondaryVoltageV: 230,
    powerFactor: 0.95,
    loadingLimitPercent: 80,
    safetyMarginKw: 0,
    fedFromPanelId: null,
    maxContinuousKw: 380,
    currentDrawKw: drawKw,
    panelIds,
    sortOrder: 0,
  }) as TransformerItem;
const unit = (
  id: string,
  name: string,
  amps: number,
  kind: 'ac' | 'dc' = 'ac',
): UnitBudgetUnit => ({
  unitId: id,
  name,
  evseNumbers: [1, 2],
  chargingKind: kind,
  budget: { kind: 'ac', maxCurrentA: amps, phases: 3, maxPowerKw: null },
});

const FORMS = {
  load: (id, name) => (
    <UnmanagedLoadForm
      siteId="s"
      load={{ id, name, estimatedDrawKw: 5 }}
      open={id !== ''}
      {...noop}
    />
  ),
  panel: (id, name, live) => (
    <PanelForm
      siteId="s"
      panel={panel(id, name, live)}
      panels={[panel(id, name, live)]}
      open={id !== ''}
      {...noop}
    />
  ),
  circuit: (id, name, live) => (
    <CircuitForm
      siteId="s"
      panelId="p"
      panelVoltageV={230}
      panelPhases={3}
      circuit={circuit(id, name, live)}
      open={id !== ''}
      {...noop}
    />
  ),
  transformer: (id, name, live) => (
    <TransformerForm
      siteId="s"
      transformer={transformer(id, name, live)}
      panels={[]}
      open={id !== ''}
      {...noop}
    />
  ),
  unit: (id, name) => (
    <UnitBudgetDialog
      siteId="s"
      stationId="sta"
      unit={unit(id, name, 32)}
      defaultPhases={3}
      open={id !== ''}
      onClose={noop.onClose}
    />
  ),
} satisfies Record<string, (id: string, name: string, live: number) => React.JSX.Element>;

function show(first: React.JSX.Element): (next: React.JSX.Element) => void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (element: React.JSX.Element): React.JSX.Element => (
    <QueryClientProvider client={client}>{element}</QueryClientProvider>
  );
  const view = render(tree(first));
  return (next) => {
    view.rerender(tree(next));
  };
}

const field = (id: string): HTMLInputElement => {
  const element = document.getElementById(id);
  if (element == null) throw new Error(`no field ${id}`);
  return element as HTMLInputElement;
};
const type = (id: string, value: string): void => {
  fireEvent.change(field(id), { target: { value } });
};
const save = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
};

beforeEach(() => {
  useAuth.setState({ permissions: ['loadManagement:write'] });
  apiMock.get.mockResolvedValue({});
  apiMock.patch.mockResolvedValue({});
  apiMock.put.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('a form of the Load Management tab', () => {
  it.each([
    ['load', 'estimated-draw', '7.5', '5', { estimatedDrawKw: 7.5 }],
    ['panel', 'breaker-rating', '160', '200', { breakerRatingAmps: 160 }],
    ['panel', 'safety-margin', '9', '2', { safetyMarginKw: 9 }],
    ['circuit', 'circuit-breaker', '32', '63', { breakerRatingAmps: 32 }],
    ['transformer', 'transformer-loading-limit', '70', '80', { loadingLimitPercent: 70 }],
    ['unit', 'unit-budget-current', '16', '32', { maxCurrentA: 16 }],
  ] as const)(
    'keeps and saves what the user typed when its record is read again (%s, %s)',
    async (form, id, typed, stored, body) => {
      const update = show(FORMS[form]('rec_1', 'First', 10));
      expect(field(id).value).toBe(stored);
      type(id, typed);
      update(FORMS[form]('rec_1', 'First', 11));
      update(FORMS[form]('rec_1', 'First', 12));
      expect(field(id).value).toBe(typed);
      save();
      const write = form === 'unit' ? apiMock.put : apiMock.patch;
      await waitFor(() => {
        expect(write).toHaveBeenCalledWith(
          expect.stringContaining('rec_1'),
          expect.objectContaining(body),
        );
      });
    },
  );

  it.each([
    ['load', 'estimated-draw', '7.5', '5'],
    ['panel', 'breaker-rating', '160', '200'],
    ['circuit', 'circuit-breaker', '32', '63'],
    ['transformer', 'transformer-loading-limit', '70', '80'],
    ['unit', 'unit-budget-current', '16', '32'],
  ] as const)(
    'shows the stored values of another record, and again after it was closed (%s)',
    (form, id, typed, stored) => {
      const update = show(FORMS[form]('rec_1', 'First', 10));
      type(id, typed);
      update(FORMS[form]('rec_2', 'Second', 10));
      expect(field(id).value).toBe(stored);
      type(id, typed);
      update(FORMS[form]('', 'Second', 10));
      update(FORMS[form]('rec_2', 'Second', 10));
      expect(field(id).value).toBe(stored);
    },
  );
});

describe('the transformer of a panel', () => {
  const form = (transformers: TransformerItem[]): React.JSX.Element => (
    <PanelForm
      siteId="s"
      panel={panel('pnl_1', 'Main', 10)}
      panels={[panel('pnl_1', 'Main', 10)]}
      transformers={transformers}
      open
      {...noop}
    />
  );

  it('shows the stored link when the transformers load after the form opened', () => {
    const update = show(form([]));
    update(form([transformer('tfm_1', 'T1', 1, ['pnl_1'])]));
    expect(field('panel-transformer').value).toBe('tfm_1');
  });

  it('never clears a link it does not know', async () => {
    show(form([]));
    save();
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalled();
    });
    expect(apiMock.patch.mock.calls[0]?.[1]).not.toHaveProperty('transformerId');
  });

  it('clears the link when the user picks none, also after another read', async () => {
    const update = show(form([transformer('tfm_1', 'T1', 1, ['pnl_1'])]));
    type('panel-transformer', '');
    update(form([transformer('tfm_1', 'T1', 2, ['pnl_1'])]));
    save();
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/sites/s/panels/pnl_1',
        expect.objectContaining({ transformerId: null }),
      );
    });
  });
});

describe('the kind of a unit limit', () => {
  it('follows the connectors while the dialog is open', () => {
    const dialog = (kind: 'ac' | 'dc'): React.JSX.Element => (
      <UnitBudgetDialog
        siteId="s"
        stationId="sta"
        unit={unit('unt_1', 'Box', 32, kind)}
        defaultPhases={3}
        open
        onClose={noop.onClose}
      />
    );
    const update = show(dialog('ac'));
    update(dialog('dc'));
    expect(field('unit-budget-kind').value).toBe('dc');
  });
});

describe('the row of a solar carport', () => {
  it('stays as picked when the site is read again', async () => {
    let reads = 0;
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/v1/sites/s/layout') return Promise.resolve([]);
      reads += 1;
      return Promise.resolve({
        siteType: 'parking_lot',
        layoutDesignType: null,
        layoutSettings: {
          siteType: 'parking_lot',
          spotsPerRow: 6,
          rows: 3,
          facingDeg: 0,
          transformers: [],
          energyAssets: [{ id: 'ena_1', row: 0 }],
        },
        powerEquipment: {
          transformers: [],
          energyAssets: [
            { id: 'ena_1', type: 'solar', name: 'Solar', capacityKwh: null, peakKwp: 100 + reads },
          ],
        },
      });
    });
    const asset = {
      id: 'ena_1',
      siteId: 's',
      type: 'solar',
      name: 'Solar',
      capacityKwh: null,
      peakKwp: 100,
      inverterKw: 100,
      maxDischargeKw: null,
      maxChargeKw: null,
      phases: 3,
      connectionTransformerId: null,
      connectionPanelId: null,
      gridCharging: 'never',
      reservePercent: 10,
      telemetry: 'none',
      readingTtlSeconds: 60,
      reading: null,
      supply: { state: 'none', counted: false, creditKw: 0, loadKw: 0 },
    } as unknown as EnergyAssetItem;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <EnergyAssetForm
          siteId="s"
          asset={asset}
          transformers={[]}
          panels={[]}
          simulatedAllowed={false}
          open
          {...noop}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(field('asset-solar-row').value).toBe('0');
    });
    type('asset-solar-row', '2');
    await client.invalidateQueries({ queryKey: ['sites', 's'] });
    expect(reads).toBe(2);
    expect(field('asset-solar-row').value).toBe('2');
    save();
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/sites/s/energy-assets/ena_1',
        expect.objectContaining({ carportRow: 2 }),
      );
    });
  });
});

describe('a field nobody edits in the open form', () => {
  it.each([
    [
      'panel',
      (margin: number) => (
        <PanelForm
          siteId="s"
          panel={{ ...panel('rec_1', 'Main', 10), safetyMarginKw: margin }}
          panels={[]}
          open
          {...noop}
        />
      ),
      'breaker-rating',
      'safety-margin',
      { breakerRatingAmps: 160 },
    ],
    [
      'transformer',
      (margin: number) => (
        <TransformerForm
          siteId="s"
          transformer={{ ...transformer('rec_1', 'T1', 10), safetyMarginKw: margin }}
          panels={[]}
          open
          {...noop}
        />
      ),
      'transformer-loading-limit',
      'transformer-safety-margin',
      { loadingLimitPercent: 100 },
    ],
    [
      'circuit',
      (amps: number) => (
        <CircuitForm
          siteId="s"
          panelId="p"
          panelVoltageV={230}
          panelPhases={3}
          circuit={{ ...circuit('rec_1', 'C1', 10), breakerRatingAmps: amps }}
          open
          {...noop}
        />
      ),
      'circuit-name',
      'circuit-breaker',
      { name: '160' },
    ],
    [
      'load',
      (kw: number) => (
        <UnmanagedLoadForm
          siteId="s"
          load={{ id: 'rec_1', name: 'Heating', estimatedDrawKw: kw }}
          open
          {...noop}
        />
      ),
      'load-name',
      'estimated-draw',
      { name: '160' },
    ],
  ] as const)(
    'shows what another user changed meanwhile and is not sent (%s)',
    async (_form, element, id, untouched, body) => {
      const update = show(element(2));
      type(id, id === 'transformer-loading-limit' ? '100' : '160');
      update(element(7));
      expect(field(untouched).value).toBe('7');
      save();
      await waitFor(() => {
        expect(apiMock.patch).toHaveBeenCalledWith(expect.stringContaining('rec_1'), body);
      });
    },
  );
});
