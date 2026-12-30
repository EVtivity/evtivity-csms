// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TFunction } from 'i18next';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: {
      get: vi.fn((url: string) => {
        if (url.startsWith('/v1/pricing-groups/')) {
          return Promise.resolve({ id: 'pgr_000000000001', name: 'Default group' });
        }
        if (url.startsWith('/v1/pricing-groups')) {
          return Promise.resolve({
            data: [{ id: 'pgr_000000000001', name: 'Default group' }],
            total: 1,
          });
        }
        if (url.startsWith('/v1/pricing/tariffs')) {
          return Promise.resolve({
            data: [{ id: 'trf_000000000001', name: 'Standard', pricingGroupName: 'Default group' }],
            total: 1,
          });
        }
        return Promise.resolve({ data: [{ id: 'opr_000000000001', name: 'Partner A' }], total: 1 });
      }),
    },
  };
});

import { api } from '@/lib/api';
import {
  EMPTY_TARIFF_MAPPING,
  TariffMappingFields,
  tariffMappingBody,
  tariffMappingErrors,
  tariffMappingValues,
} from '../roaming/TariffMappingFields';
import type { TariffMappingValues } from '../roaming/TariffMappingFields';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const t = ((key: string) => key) as unknown as TFunction;

afterEach(() => {
  cleanup();
});

describe('tariff mapping form helpers', () => {
  it('sends exactly one source and null for every partner', () => {
    expect(
      tariffMappingBody({
        ocpiTariffId: ' T-1 ',
        partnerId: '',
        source: 'pricingGroup',
        tariffId: 'trf_000000000001',
        pricingGroupId: 'pgr_000000000001',
      }),
    ).toEqual({
      ocpiTariffId: 'T-1',
      partnerId: null,
      tariffId: null,
      pricingGroupId: 'pgr_000000000001',
    });
  });

  it('reads a stored mapping back into the form', () => {
    expect(
      tariffMappingValues({
        ocpiTariffId: 'T-1',
        partnerId: 'opr_000000000001',
        tariffId: 'trf_000000000001',
        pricingGroupId: null,
      }),
    ).toEqual({
      ocpiTariffId: 'T-1',
      partnerId: 'opr_000000000001',
      source: 'tariff',
      tariffId: 'trf_000000000001',
      pricingGroupId: '',
    });
  });

  it('requires the OCPI tariff id and the selected source', () => {
    expect(tariffMappingErrors(EMPTY_TARIFF_MAPPING, t)).toEqual({
      ocpiTariffId: 'validation.required',
      source: 'validation.required',
    });
  });

  it.each([
    ['T-1.a_b~c', {}],
    [' T-1 ', {}],
    ['T 1', { ocpiTariffId: 'roaming.tariffs.ocpiTariffIdFormat' }],
    ['T/1', { ocpiTariffId: 'roaming.tariffs.ocpiTariffIdFormat' }],
  ])('takes the characters of an OCPI id only: %j', (ocpiTariffId, expected) => {
    const values = { ...EMPTY_TARIFF_MAPPING, ocpiTariffId, pricingGroupId: 'pgr_000000000001' };
    expect(tariffMappingErrors(values, t)).toEqual(expected);
  });
});

describe('TariffMappingFields', () => {
  it('says what is missing to a viewer that cannot read pricing', () => {
    useAuth.setState({ permissions: ['roaming:write'] });
    try {
      renderFields({ ...EMPTY_TARIFF_MAPPING, source: 'tariff' });
      expect(screen.getByText('roaming.tariffs.noPricingAccess')).toBeTruthy();
      expect(screen.queryByLabelText('roaming.tariffs.internalTariff')).toBeNull();
    } finally {
      useAuth.setState({ permissions: permissionCatalog.all() });
    }
  });

  it('names the pricing group of each tariff', async () => {
    renderFields({ ...EMPTY_TARIFF_MAPPING, source: 'tariff' });
    expect(await screen.findByRole('option', { name: 'Standard (Default group)' })).toBeTruthy();
  });

  it('shows a failed tariff list with Retry', async () => {
    // The tariff list only: the partner picker reads its list first.
    const get = vi.spyOn(api, 'get');
    const answer = get.getMockImplementation();
    let failed = false;
    get.mockImplementation((url: string) => {
      if (!failed && url.startsWith('/v1/pricing/tariffs')) {
        failed = true;
        return Promise.reject(new Error('down'));
      }
      return answer?.(url) ?? Promise.resolve({ data: [], total: 0 });
    });
    renderFields({ ...EMPTY_TARIFF_MAPPING, source: 'tariff' });
    expect(await screen.findByText('roaming.tariffs.loadFailed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByRole('option', { name: /Standard/ })).toBeTruthy();
  });

  function renderFields(values: TariffMappingValues, onChange = vi.fn()) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TariffMappingFields idPrefix="t" values={values} onChange={onChange} errors={{}} />
      </QueryClientProvider>,
    );
    return onChange;
  }

  it('searches pricing groups for a pricing group source and partners with "all partners"', async () => {
    const onChange = renderFields(EMPTY_TARIFF_MAPPING);
    const group = screen.getByLabelText('roaming.tariffs.pricingGroup');
    expect(group.getAttribute('placeholder')).toBe('roaming.tariffs.selectPricingGroup');
    fireEvent.focus(group);
    fireEvent.click(await screen.findByRole('option', { name: 'Default group' }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ pricingGroupId: 'pgr_000000000001' }),
    );
    const partner = screen.getByLabelText('roaming.tariffs.partner');
    expect(partner.getAttribute('placeholder')).toBe('roaming.tariffs.allPartners');
    fireEvent.focus(partner);
    expect(await screen.findByRole('option', { name: 'Partner A' })).toBeDefined();
    expect(screen.getByText('roaming.tariffs.sourcePricingGroupHint')).toBeDefined();
  });

  it('picks a partner from the partner search', async () => {
    const onChange = renderFields(EMPTY_TARIFF_MAPPING);
    fireEvent.focus(screen.getByLabelText('roaming.tariffs.partner'));
    fireEvent.click(await screen.findByRole('option', { name: 'Partner A' }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ partnerId: 'opr_000000000001' }),
    );
  });

  it('switches the source to a tariff', () => {
    const onChange = renderFields(EMPTY_TARIFF_MAPPING);
    fireEvent.change(screen.getByLabelText('roaming.tariffs.publishedFrom'), {
      target: { value: 'tariff' },
    });
    expect(onChange).toHaveBeenCalledWith({ ...EMPTY_TARIFF_MAPPING, source: 'tariff' });
  });

  it('shows a picked pricing group past the first page by its name', async () => {
    renderFields({ ...EMPTY_TARIFF_MAPPING, pricingGroupId: 'pgr_000000000001' });
    expect(await screen.findByDisplayValue('Default group')).toBeDefined();
  });

  it('lists tariffs for a tariff source', async () => {
    renderFields({ ...EMPTY_TARIFF_MAPPING, source: 'tariff' });
    expect(await screen.findByRole('option', { name: 'Standard (Default group)' })).toBeDefined();
    expect(screen.getByText('roaming.tariffs.sourceTariffHint')).toBeDefined();
  });
});
