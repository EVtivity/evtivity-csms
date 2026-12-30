// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import i18next from 'i18next';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

import { PricingDisplay, type OtherPrice, type PricingInfo } from '../PricingDisplay';

const pricing: PricingInfo = {
  currency: 'EUR',
  pricePerKwh: '0.49',
  pricePerMinute: null,
  pricePerSession: '1.50',
  idleFeePricePerMinute: null,
  taxRate: '0.19',
};

describe('PricingDisplay', () => {
  beforeAll(async () => {
    await i18next.init({ lng: 'en', resources: {} });
  });

  afterEach(async () => {
    cleanup();
    await i18next.changeLanguage('en');
  });

  it('shows prices with the separators and symbol position of German', async () => {
    await i18next.changeLanguage('de');
    render(<PricingDisplay pricing={pricing} priceDisplay="net" />);
    // Testing Library normalizes the non-breaking space before the symbol.
    expect(screen.getByText('0,49 €/charger.unitKwh')).toBeDefined();
  });

  it('says that charging is free when only fees around it cost money', () => {
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          pricePerKwh: null,
          pricePerMinute: null,
          pricePerSession: null,
          idleFeePricePerMinute: '0.10',
        }}
        priceDisplay="net"
      />,
    );
    expect(screen.getByTestId('price-energy').textContent).toBe('charger.pricingFree');
    expect(screen.getByTestId('price-idle').textContent).toContain('0.10');
  });

  it('says that the site is free in place of its prices while Free Vend is on', () => {
    render(<PricingDisplay pricing={{ ...pricing, isFreeVend: true }} priceDisplay="net" />);
    expect(screen.getByText('charger.freeVendBadge')).toBeDefined();
    expect(screen.queryByText(/0\.49|1\.50/)).toBeNull();
  });

  it('shows prices in English format for English', async () => {
    await i18next.changeLanguage('en');
    render(<PricingDisplay pricing={pricing} priceDisplay="net" />);
    expect(screen.getByText('€0.49/charger.unitKwh')).toBeDefined();
  });

  it('adds the tax rate to every price for gross display', async () => {
    await i18next.changeLanguage('en');
    render(<PricingDisplay pricing={{ ...pricing, pricePerKwh: '0.2152' }} priceDisplay="gross" />);
    expect(screen.getByText('€0.2561/charger.unitKwh')).toBeDefined();
    expect(screen.getByText('charger.taxIncluded')).toBeDefined();
  });

  it('shows net prices and says that tax is added for net display', async () => {
    await i18next.changeLanguage('en');
    render(<PricingDisplay pricing={{ ...pricing, pricePerKwh: '0.2152' }} priceDisplay="net" />);
    expect(screen.getByText('€0.2152/charger.unitKwh')).toBeDefined();
    expect(screen.getByText('charger.taxExcluded')).toBeDefined();
  });

  it('shows gross-basis prices as entered for gross display', async () => {
    await i18next.changeLanguage('en');
    render(
      <PricingDisplay
        pricing={{ ...pricing, pricePerKwh: '0.357', taxBasis: 'gross' }}
        priceDisplay="gross"
      />,
    );
    expect(screen.getByText('€0.357/charger.unitKwh')).toBeDefined();
    expect(screen.getByText('charger.taxIncluded')).toBeDefined();
  });

  it('takes the tax out of gross-basis prices for net display', async () => {
    await i18next.changeLanguage('en');
    render(
      <PricingDisplay
        pricing={{ ...pricing, pricePerKwh: '0.357', taxBasis: 'gross' }}
        priceDisplay="net"
      />,
    );
    expect(screen.getByText('€0.30/charger.unitKwh')).toBeDefined();
    expect(screen.getByText('charger.taxExcluded')).toBeDefined();
  });

  it('shows a session fee as money rounded to the cent, as it is billed', async () => {
    await i18next.changeLanguage('en');
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          currency: 'USD',
          pricePerKwh: null,
          pricePerSession: '0.50',
          taxRate: '0.0825',
        }}
        priceDisplay="gross"
      />,
    );
    // 0.50 plus 8.25% tax is 0.54125: a rate would show $0.5413, a fee shows $0.54.
    expect(screen.getByText('$0.54')).toBeDefined();
  });

  it('shows no tax note without a tax rate', async () => {
    await i18next.changeLanguage('en');
    render(<PricingDisplay pricing={{ ...pricing, taxRate: null }} priceDisplay="gross" />);
    expect(screen.getByText('€0.49/charger.unitKwh')).toBeDefined();
    expect(screen.queryByText('charger.taxIncluded')).toBeNull();
  });

  it('shows free when every price is zero, whatever the tax rate', () => {
    render(
      <PricingDisplay
        pricing={{ ...pricing, pricePerKwh: '0', pricePerSession: null, taxRate: '0.19' }}
        priceDisplay="gross"
      />,
    );
    expect(screen.getByText('charger.pricingFree')).toBeDefined();
  });

  it('shows days without a time window as all day, with the site timezone', () => {
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          restrictions: { daysOfWeek: [0, 6] },
          timezone: 'America/Los_Angeles',
        }}
        priceDisplay="net"
      />,
    );
    expect(
      screen.getByText('charger.day.sat, charger.day.sun charger.restrictionAllDay'),
    ).toBeDefined();
    expect(screen.getByText('charger.restrictionTimezone')).toBeDefined();
  });

  it('shows no timezone label without a time or day restriction', () => {
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          restrictions: { energyThresholdKwh: 50 },
          timezone: 'Europe/Berlin',
        }}
        priceDisplay="net"
      />,
    );
    expect(screen.queryByText('charger.restrictionTimezone')).toBeNull();
  });

  it('notes that the price can change during the session', () => {
    render(
      <PricingDisplay
        pricing={{ ...pricing, priceChangesDuringSession: true }}
        priceDisplay="net"
      />,
    );
    expect(screen.getByText('charger.priceChangesDuringSession')).toBeDefined();
  });

  it('shows the AC and DC prices side by side when they differ', async () => {
    await i18next.changeLanguage('en');
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          taxRate: null,
          byChargingKind: [
            {
              chargingKind: 'ac',
              pricePerKwh: '0.30',
              pricePerMinute: null,
              pricePerSession: null,
              idleFeePricePerMinute: null,
              taxRate: null,
            },
            {
              chargingKind: 'dc',
              pricePerKwh: '0.60',
              pricePerMinute: null,
              pricePerSession: null,
              idleFeePricePerMinute: null,
              taxRate: null,
            },
          ],
        }}
        priceDisplay="net"
      />,
    );
    expect(screen.getByTestId('pricing-ac')).toBeDefined();
    expect(screen.getByTestId('pricing-dc')).toBeDefined();
    expect(screen.getAllByText('charger.chargingKindAc').length).toBeGreaterThan(0);
    expect(screen.getByText('€0.30/charger.unitKwh')).toBeDefined();
    expect(screen.getByText('€0.60/charger.unitKwh')).toBeDefined();
    expect(screen.queryByText('€0.49/charger.unitKwh')).toBeNull();
  });

  const kind = (
    chargingKind: 'ac' | 'dc',
    over: Partial<NonNullable<PricingInfo['byChargingKind']>[number]> = {},
  ): NonNullable<PricingInfo['byChargingKind']>[number] => ({
    chargingKind,
    pricePerKwh: null,
    pricePerMinute: null,
    pricePerSession: null,
    idleFeePricePerMinute: null,
    taxRate: null,
    ...over,
  });

  it('puts the prices of the chosen port first', () => {
    const show = (evseId: number | null): (string | null)[] => {
      cleanup();
      render(
        <PricingDisplay
          pricing={{
            ...pricing,
            byChargingKind: [kind('ac'), kind('dc', { pricePerKwh: '0.60' })],
            evseFree: [
              { evseId: 1, free: false, chargingKind: 'ac' },
              { evseId: 2, free: false, chargingKind: 'dc' },
              { evseId: 3, free: false },
            ],
          }}
          priceDisplay="net"
          evseId={evseId}
        />,
      );
      return screen.getAllByTestId(/^pricing-(ac|dc)$/).map((b) => b.getAttribute('data-testid'));
    };
    expect(show(2)).toEqual(['pricing-dc', 'pricing-ac']);
    for (const other of [1, 3, null]) expect(show(other)).toEqual(['pricing-ac', 'pricing-dc']);
  });

  it('shows AC and DC prices when the Both tariff is free', async () => {
    await i18next.changeLanguage('en');
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          pricePerKwh: '0',
          pricePerSession: '0',
          taxRate: null,
          byChargingKind: [
            kind('ac', { pricePerKwh: '0.30' }),
            kind('dc', { pricePerKwh: '0.50' }),
          ],
        }}
        priceDisplay="net"
      />,
    );
    expect(screen.queryByText('charger.pricingFree')).toBeNull();
    expect(screen.getByText('€0.30/charger.unitKwh')).toBeDefined();
    expect(screen.getByText('€0.50/charger.unitKwh')).toBeDefined();
  });

  it('shows free only when every kind is free', () => {
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          byChargingKind: [kind('ac', { pricePerKwh: '0' }), kind('dc', { pricePerKwh: '0' })],
        }}
        priceDisplay="net"
      />,
    );
    expect(screen.getByText('charger.pricingFree')).toBeDefined();
  });

  it('shows each kind its session fee, idle fee and tax note', async () => {
    await i18next.changeLanguage('en');
    render(
      <PricingDisplay
        pricing={{
          ...pricing,
          taxRate: null,
          byChargingKind: [
            kind('ac', { pricePerKwh: '0.30', taxRate: '0.07' }),
            kind('dc', {
              pricePerKwh: '0.50',
              pricePerSession: '1.00',
              idleFeePricePerMinute: '0.10',
              taxRate: '0.19',
            }),
          ],
        }}
        priceDisplay="net"
      />,
    );
    expect(screen.getByTestId('price-session').textContent).toBe('€1.00');
    expect(screen.getByTestId('price-idle').textContent).toBe('€0.10/charger.unitMin');
    // The rates differ, so each kind carries its own note.
    expect(screen.getAllByText('charger.taxExcluded')).toHaveLength(2);
  });

  describe('everything that can be charged', () => {
    const full: PricingInfo = {
      ...pricing,
      currency: 'USD',
      pricePerKwh: '0.45',
      pricePerMinute: '0.10',
      pricePerSession: '1.50',
      idleFeePricePerMinute: '0.80',
      reservationFeePerMinute: '0.25',
      idleGraceMinutes: 10,
      taxRate: null,
    };

    it('names every part without anything to open', () => {
      const { container } = render(<PricingDisplay pricing={full} priceDisplay="net" />);
      expect(screen.getByTestId('price-energy').textContent).toBe('$0.45/charger.unitKwh');
      expect(screen.getByTestId('price-time').textContent).toBe('$0.10/charger.unitMin');
      expect(screen.getByTestId('price-session').textContent).toBe('$1.50');
      expect(screen.getByTestId('price-idle').textContent).toBe('$0.80/charger.unitMin');
      // The time price and the idle fee run for the same minutes: said beside the fee.
      expect(screen.getByText('charger.price.idleAfter charger.price.idleAndTime')).toBeDefined();
      expect(container.querySelector('[aria-expanded], [hidden]')).toBeNull();
    });

    it('names only the parts the tariff has', () => {
      render(
        <PricingDisplay
          pricing={{ ...full, pricePerMinute: '0', pricePerSession: null, idleGraceMinutes: 0 }}
          priceDisplay="net"
        />,
      );
      expect(screen.queryByTestId('price-time')).toBeNull();
      expect(screen.queryByTestId('price-session')).toBeNull();
      expect(screen.getByText('charger.price.idleAtOnce')).toBeDefined();
    });

    it('names the reservation fee to drivers only', () => {
      render(<PricingDisplay pricing={full} priceDisplay="net" />);
      expect(screen.queryByTestId('price-reservation')).toBeNull();
      cleanup();
      render(<PricingDisplay pricing={full} priceDisplay="net" showReservationFee />);
      expect(screen.getByTestId('price-reservation').textContent).toBe('$0.25/charger.unitMin');
    });

    const at = (over: Partial<OtherPrice>): OtherPrice => ({
      pricePerKwh: '0.45',
      pricePerMinute: '0.10',
      pricePerSession: '1.50',
      idleFeePricePerMinute: '0.80',
      taxRate: null,
      restrictions: null,
      chargingKind: null,
      ...over,
    });
    const evening = at({
      pricePerKwh: '0.68',
      restrictions: {
        daysOfWeek: [1, 2, 3, 4, 5],
        timeRange: { startTime: '17:00', endTime: '20:00' },
      },
      isNext: true,
    });
    const periods = {
      ...full,
      timezone: 'America/Denver',
      priceChangesDuringSession: true,
      // 17:00 in Denver.
      nextPrices: [{ ...evening, startsAt: '2026-12-25T00:00:00.000Z' }],
      otherPrices: [
        at({ pricePerKwh: '3.00', restrictions: { energyThresholdKwh: 100 } }),
        evening,
        at({ pricePerKwh: '0.40', restrictions: { holidays: true } }),
        at({ pricePerKwh: '0.30' }),
      ],
    };
    const button = () => screen.getByRole('button', { name: /charger.price.show/ });
    const others = () => screen.getByTestId('pricing-other-times').textContent;

    it('always shows the next price and the price from an energy amount on, in one line each', () => {
      render(<PricingDisplay pricing={periods} priceDisplay="net" />);
      expect(screen.getByTestId('pricing-next').textContent).toBe(
        'charger.price.from$0.68/charger.unitKwh, $0.10/charger.unitMin, charger.price.short.session, charger.price.short.idle',
      );
      expect(screen.getByTestId('pricing-energy-step').textContent).toContain(
        'charger.restrictionEnergyThreshold$3.00/charger.unitKwh',
      );
      expect(screen.getByText('charger.priceChangesDuringSession')).toBeDefined();
      expect(screen.getByText('charger.restrictionTimezone')).toBeDefined();
    });

    it('keeps the other periods behind a button that counts them, open until it is closed', () => {
      const { rerender } = render(<PricingDisplay pricing={periods} priceDisplay="net" />);
      expect(button().getAttribute('aria-expanded')).toBe('false');
      expect(others()).toBe('');
      fireEvent.click(button());
      expect(others()).toContain('charger.restrictionHolidays$0.40/charger.unitKwh');
      expect(others()).toContain('charger.price.allOtherTimes$0.30/charger.unitKwh');
      // The next price and the energy step are not named twice.
      expect(others()).not.toContain('$0.68');
      expect(others()).not.toContain('$3.00');
      // The prices are read again: the driver's choice stays.
      rerender(<PricingDisplay pricing={{ ...periods }} priceDisplay="net" />);
      expect(button().getAttribute('aria-expanded')).toBe('true');
      fireEvent.click(button());
      expect(others()).toBe('');
    });

    it('needs no button without other periods', () => {
      render(
        <PricingDisplay
          pricing={{ ...full, otherPrices: periods.otherPrices.slice(0, 2) }}
          priceDisplay="net"
        />,
      );
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.getByText('charger.price.fixedAtStart')).toBeDefined();
    });

    it('is one line on the checkout, with everything behind the button', () => {
      render(<PricingDisplay pricing={periods} priceDisplay="net" summary />);
      expect(screen.getByTestId('pricing-all').textContent).toBe(
        'charger.price.now$0.45/charger.unitKwh, $0.10/charger.unitMin, charger.price.short.session, charger.price.short.idle',
      );
      expect(screen.queryByTestId('pricing-next')).toBeNull();
      expect(screen.getByText('charger.priceChangesDuringSession')).toBeDefined();
      fireEvent.click(button());
      expect(screen.getByTestId('price-idle')).toBeDefined();
      expect(screen.getByTestId('pricing-next')).toBeDefined();
      expect(screen.getByTestId('pricing-energy-step')).toBeDefined();
      expect(others()).toContain('charger.restrictionHolidays');
      cleanup();
      // Nothing to leave for a button: the checkout shows the parts.
      render(<PricingDisplay pricing={full} priceDisplay="net" summary />);
      expect(screen.getByTestId('price-energy')).toBeDefined();
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('announces the hold where one is placed', () => {
      render(<PricingDisplay pricing={full} priceDisplay="net" holdCents={5000} />);
      expect(screen.getByTestId('pricing-hold').textContent).toBe('guest.preAuthHold');
      cleanup();
      render(<PricingDisplay pricing={full} priceDisplay="net" />);
      expect(screen.queryByTestId('pricing-hold')).toBeNull();
    });
  });

  describe('tariff current limit', () => {
    it('shows the limit with the price of an AC station', () => {
      render(
        <PricingDisplay
          pricing={{ ...pricing, maxCurrentA: 16, chargingKind: 'ac' }}
          priceDisplay="net"
        />,
      );
      expect(screen.getByTestId('pricing-current-limit').textContent).toBe('charger.maxCurrent');
    });

    it('names AC charging when the prices are not for AC only', () => {
      render(
        <PricingDisplay
          pricing={{ ...pricing, maxCurrentA: 16, chargingKind: null }}
          priceDisplay="net"
        />,
      );
      expect(screen.getByTestId('pricing-current-limit').textContent).toBe('charger.maxCurrentAc');
    });

    it('shows the limit at a free charger too', () => {
      render(
        <PricingDisplay
          pricing={{
            ...pricing,
            pricePerKwh: '0',
            pricePerSession: null,
            taxRate: null,
            maxCurrentA: 10,
            chargingKind: 'ac',
          }}
          priceDisplay="net"
        />,
      );
      expect(screen.getByText('charger.pricingFree')).toBeDefined();
      expect(screen.getByTestId('pricing-current-limit')).toBeDefined();
    });

    it('shows no limit without one', () => {
      render(<PricingDisplay pricing={{ ...pricing, maxCurrentA: null }} priceDisplay="net" />);
      expect(screen.queryByTestId('pricing-current-limit')).toBeNull();
    });

    it('shows the limit under the AC price only when AC and DC prices differ', () => {
      render(
        <PricingDisplay
          pricing={{
            ...pricing,
            maxCurrentA: 16,
            chargingKind: null,
            byChargingKind: [
              { ...pricing, chargingKind: 'ac', maxCurrentA: 16 },
              { ...pricing, chargingKind: 'dc', pricePerKwh: '0.69', maxCurrentA: null },
            ],
          }}
          priceDisplay="net"
        />,
      );
      expect(screen.getByTestId('pricing-current-limit-ac').textContent).toBe('charger.maxCurrent');
      expect(screen.queryByTestId('pricing-current-limit-dc')).toBeNull();
      expect(screen.queryByTestId('pricing-current-limit')).toBeNull();
    });
  });
});
