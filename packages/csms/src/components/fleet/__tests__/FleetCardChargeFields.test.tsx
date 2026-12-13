// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FleetCardChargeScope } from '@evtivity/lib/fleet-usage-limits';

const h = vi.hoisted(() => ({ get: vi.fn(), fleetUser: false }));

vi.mock('@/lib/auth', () => ({
  useIsFleetUser: () => h.fleetUser,
  useAuth: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      permissions: ['sites:read'],
      hasAllSiteAccess: true,
      accessScope: 'sites',
      fleetIds: [],
    }),
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ api: { get: h.get } }));

import {
  CARD_USAGE_LIMIT_FIELDS,
  FleetCardChargeScopeField,
  FleetCardUsageLimitFields,
  chargeSitesValid,
  isSameSiteSet,
  parseUsageLimitInput,
  parseUsageLimits,
  type CardUsageLimitField,
  type CardUsageLimitInputs,
} from '../FleetCardChargeFields';

const SITES = [
  { id: 'sit_1', name: 'Depot North' },
  { id: 'sit_2', name: null },
];

function ScopeHarness({
  initialScope = 'network',
  initialSites = [],
  onSites,
}: {
  initialScope?: FleetCardChargeScope;
  initialSites?: string[];
  onSites?: (ids: string[]) => void;
}): React.JSX.Element {
  const [scope, setScope] = useState<FleetCardChargeScope>(initialScope);
  const [siteIds, setSiteIds] = useState<string[]>(initialSites);
  return (
    <>
      <FleetCardChargeScopeField
        idPrefix="card"
        fleetId="flt_1"
        scope={scope}
        onScopeChange={setScope}
        siteIds={siteIds}
        onSiteIdsChange={(ids) => {
          setSiteIds(ids);
          onSites?.(ids);
        }}
        error={undefined}
      />
      <p data-testid="scope">{scope}</p>
    </>
  );
}

function renderScope(props: Parameters<typeof ScopeHarness>[0] = {}): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ScopeHarness {...props} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.fleetUser = false;
});

describe('FleetCardChargeScopeField', () => {
  it('offers the three scopes and shows the sites picker only for Chosen Sites', async () => {
    h.get.mockResolvedValue({ data: SITES });
    renderScope();
    const select = screen.getByLabelText<HTMLSelectElement>('fleets.cards.chargeScope.label');
    expect([...select.options].map((o) => o.value)).toEqual(['network', 'fleet_stations', 'sites']);
    expect(screen.queryByTestId('card-sites-list')).toBeNull();
    expect(h.get).not.toHaveBeenCalled();

    fireEvent.change(select, { target: { value: 'fleet_stations' } });
    expect(screen.getByTestId('scope').textContent).toBe('fleet_stations');
    expect(screen.queryByTestId('card-sites-list')).toBeNull();

    fireEvent.change(select, { target: { value: 'sites' } });
    expect(screen.getByTestId('card-sites-list')).toBeTruthy();
    // An operator searches every site; the first results open on focus.
    fireEvent.focus(screen.getByLabelText('sites.searchPlaceholder'));
    expect(await screen.findByRole('option', { name: 'Depot North' })).toBeTruthy();
    expect(h.get).toHaveBeenCalledWith('/v1/sites?page=1&limit=10');

    fireEvent.change(select, { target: { value: 'network' } });
    expect(screen.queryByTestId('card-sites-list')).toBeNull();
  });

  it('ignores a value that is not a scope', () => {
    renderScope();
    const select = screen.getByLabelText('fleets.cards.chargeScope.label');
    fireEvent.change(select, { target: { value: 'partners' } });
    expect(screen.getByTestId('scope').textContent).toBe('network');
  });

  it('adds sites through the search and removes them with their remove button', async () => {
    h.get.mockResolvedValue({ data: SITES, total: 2 });
    const onSites = vi.fn();
    renderScope({ initialScope: 'sites', onSites });
    fireEvent.focus(screen.getByLabelText('sites.searchPlaceholder'));
    fireEvent.click(await screen.findByRole('option', { name: 'Depot North' }));
    expect(onSites).toHaveBeenLastCalledWith(['sit_1']);
    expect(screen.getByText('Depot North')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'sites.picker.removeSite' }));
    expect(onSites).toHaveBeenLastCalledWith([]);
  });

  it('names a site picked before by id, also past the first page of results', async () => {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/sites?ids=sit_far&limit=100'
          ? { data: [{ id: 'sit_far', name: 'Far Depot' }], total: 1 }
          : { data: SITES, total: 2 },
      ),
    );
    renderScope({ initialScope: 'sites', initialSites: ['sit_far'] });
    expect(await screen.findByText('Far Depot')).toBeTruthy();
  });

  it('lists a fleet user only its fleet sites and drops operator sites it changes', async () => {
    h.fleetUser = true;
    h.get.mockResolvedValue({ data: [SITES[0]] });
    const onSites = vi.fn();
    renderScope({ initialScope: 'sites', initialSites: ['sit_op'], onSites });
    expect(await screen.findByText('Depot North')).toBeTruthy();
    expect(h.get).toHaveBeenCalledWith('/v1/fleets/flt_1/card-sites');
    expect(screen.getByTestId('card-operator-sites')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Depot North'));
    expect(onSites).toHaveBeenLastCalledWith(['sit_1']);
  });
});

function LimitsHarness({ invalid = [] }: { invalid?: CardUsageLimitField[] }): React.JSX.Element {
  const [values, setValues] = useState<CardUsageLimitInputs>({
    dailySessionLimit: '',
    concurrentSessionLimit: '3',
    monthlyEnergyLimitKwh: '',
  });
  return (
    <FleetCardUsageLimitFields
      idPrefix="card"
      values={values}
      onChange={(field, value) => {
        setValues((prev) => ({ ...prev, [field]: value }));
      }}
      invalid={invalid}
    />
  );
}

describe('FleetCardUsageLimitFields', () => {
  it('shows the three limits as whole-number fields with their bounds', () => {
    render(<LimitsHarness />);
    const daily = screen.getByLabelText<HTMLInputElement>('fleets.cards.usageLimits.daily');
    const concurrent = screen.getByLabelText<HTMLInputElement>(
      'fleets.cards.usageLimits.concurrent',
    );
    const energy = screen.getByLabelText<HTMLInputElement>('fleets.cards.usageLimits.energy');
    expect([daily.min, daily.max, daily.step]).toEqual(['1', '1000', '1']);
    expect([concurrent.min, concurrent.max]).toEqual(['1', '100']);
    expect([energy.min, energy.max]).toEqual(['1', '1000000']);
    expect(concurrent.value).toBe('3');
    fireEvent.change(daily, { target: { value: '12' } });
    expect(daily.value).toBe('12');
    expect(screen.queryByText('fleets.cards.usageLimits.invalid')).toBeNull();
  });

  it('marks only the invalid fields', () => {
    render(<LimitsHarness invalid={['monthlyEnergyLimitKwh']} />);
    const energy = screen.getByLabelText('fleets.cards.usageLimits.energy');
    expect(energy.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByLabelText('fleets.cards.usageLimits.daily').getAttribute('aria-invalid'),
    ).toBe(null);
    expect(screen.getAllByText('fleets.cards.usageLimits.invalid')).toHaveLength(1);
  });
});

describe('usage limit parsing', () => {
  it('reads empty as no limit and refuses anything outside the bounds or not whole', () => {
    const bounds = { min: 1, max: 100 };
    expect(parseUsageLimitInput('', bounds)).toBeNull();
    expect(parseUsageLimitInput('  ', bounds)).toBeNull();
    expect(parseUsageLimitInput('1', bounds)).toBe(1);
    expect(parseUsageLimitInput(' 100 ', bounds)).toBe(100);
    for (const text of ['0', '101', '-1', '1.5', '1e2', 'abc', '+5']) {
      expect(parseUsageLimitInput(text, bounds)).toBe('invalid');
    }
  });

  it('checks each card limit against its own bounds', () => {
    const bounds = Object.fromEntries(CARD_USAGE_LIMIT_FIELDS.map((f) => [f.field, f.bounds]));
    expect(bounds).toEqual({
      dailySessionLimit: { min: 1, max: 1000 },
      concurrentSessionLimit: { min: 1, max: 100 },
      monthlyEnergyLimitKwh: { min: 1, max: 1_000_000 },
    });
    expect(
      parseUsageLimits({
        dailySessionLimit: '1000',
        concurrentSessionLimit: '101',
        monthlyEnergyLimitKwh: '',
      }),
    ).toEqual({
      values: {
        dailySessionLimit: 1000,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
      },
      invalid: ['concurrentSessionLimit'],
    });
  });

  it('needs 1 to 100 sites for Chosen Sites only', () => {
    expect(chargeSitesValid('network', [])).toBe(true);
    expect(chargeSitesValid('fleet_stations', [])).toBe(true);
    expect(chargeSitesValid('sites', [])).toBe(false);
    expect(chargeSitesValid('sites', ['a'])).toBe(true);
    const hundred = Array.from({ length: 100 }, (_, i) => `s${String(i)}`);
    expect(chargeSitesValid('sites', hundred)).toBe(true);
    expect(chargeSitesValid('sites', [...hundred, 'x'])).toBe(false);
  });

  it('compares site sets without order', () => {
    expect(isSameSiteSet(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(isSameSiteSet(['a'], ['a', 'b'])).toBe(false);
    expect(isSameSiteSet(['a', 'b'], ['a', 'c'])).toBe(false);
  });
});
