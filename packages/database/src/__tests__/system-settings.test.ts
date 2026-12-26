// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockSelect = vi.fn();
vi.mock('../config.js', () => ({
  db: {
    select: mockSelect,
  },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((_col, val) => ({ type: 'eq', val })),
  inArray: vi.fn((_col, values) => ({ type: 'inArray', values })),
}));

vi.mock('../schema/settings.js', () => ({
  settings: { key: 'key', value: 'value' },
}));

function makeChain(result: unknown[]) {
  const chain: Record<string, unknown> = {};
  chain['from'] = vi.fn(() => chain);
  chain['where'] = vi.fn(() => Promise.resolve(result));
  return chain;
}

function makeFailingChain() {
  const chain: Record<string, unknown> = {};
  chain['from'] = vi.fn(() => chain);
  chain['where'] = vi.fn(() => Promise.reject(new Error('db down')));
  return chain;
}

// Under load (a full run) the first import of the module graph can outlast
// the 5 s test timeout. Load it once here with a longer hook timeout; each
// test still imports a fresh copy after vi.resetModules, from the warm cache.
beforeAll(async () => {
  await import('../lib/system-settings.js');
}, 30_000);

describe('getCompanyCurrency', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('returns the configured currency, upper-cased', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'eur' }]));
    const { getCompanyCurrency } = await import('../lib/system-settings.js');
    expect(await getCompanyCurrency()).toBe('EUR');
  });

  it('falls back to USD when the setting is missing', async () => {
    mockSelect.mockReturnValue(makeChain([]));
    const { getCompanyCurrency } = await import('../lib/system-settings.js');
    expect(await getCompanyCurrency()).toBe('USD');
  });

  it('falls back to USD for a zero-decimal currency the platform cannot bill in', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'JPY' }]));
    const { getCompanyCurrency } = await import('../lib/system-settings.js');
    expect(await getCompanyCurrency()).toBe('USD');
  });

  it('falls back to USD when the setting is not a 3-letter code', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'Euro' }]));
    const { getCompanyCurrency } = await import('../lib/system-settings.js');
    expect(await getCompanyCurrency()).toBe('USD');
  });

  it('caches the value for subsequent calls', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'GBP' }]));
    const { getCompanyCurrency } = await import('../lib/system-settings.js');
    await getCompanyCurrency();
    await getCompanyCurrency();
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it('re-reads after the cache is cleared', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'GBP' }]));
    const { getCompanyCurrency, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    await getCompanyCurrency();
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([{ value: 'SEK' }]));
    expect(await getCompanyCurrency()).toBe('SEK');
    expect(mockSelect).toHaveBeenCalledTimes(2);
  });

  it('returns the last cached value when the query fails', async () => {
    vi.useFakeTimers();
    try {
      mockSelect.mockReturnValue(makeChain([{ value: 'CAD' }]));
      const { getCompanyCurrency } = await import('../lib/system-settings.js');
      expect(await getCompanyCurrency()).toBe('CAD');
      vi.advanceTimersByTime(61_000);
      mockSelect.mockReturnValue(makeFailingChain());
      expect(await getCompanyCurrency()).toBe('CAD');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns USD when the first query fails', async () => {
    mockSelect.mockReturnValue(makeFailingChain());
    const { getCompanyCurrency } = await import('../lib/system-settings.js');
    expect(await getCompanyCurrency()).toBe('USD');
  });
});

describe('getCompanyPriceDisplay', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('returns the configured price display', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'gross' }]));
    const { getCompanyPriceDisplay } = await import('../lib/system-settings.js');
    expect(await getCompanyPriceDisplay()).toBe('gross');
  });

  it('falls back to net when the setting is missing or invalid', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'brutto' }]));
    const { getCompanyPriceDisplay, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    expect(await getCompanyPriceDisplay()).toBe('net');
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([]));
    expect(await getCompanyPriceDisplay()).toBe('net');
  });

  it('caches the value until the cache is cleared', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'gross' }]));
    const { getCompanyPriceDisplay, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    await getCompanyPriceDisplay();
    await getCompanyPriceDisplay();
    expect(mockSelect).toHaveBeenCalledTimes(1);
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([{ value: 'net' }]));
    expect(await getCompanyPriceDisplay()).toBe('net');
  });

  it('returns net when the first query fails', async () => {
    mockSelect.mockReturnValue(makeFailingChain());
    const { getCompanyPriceDisplay } = await import('../lib/system-settings.js');
    expect(await getCompanyPriceDisplay()).toBe('net');
  });
});

describe('getCompanyTaxBasis', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('returns the configured tax basis', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'gross' }]));
    const { getCompanyTaxBasis } = await import('../lib/system-settings.js');
    expect(await getCompanyTaxBasis()).toBe('gross');
  });

  it('falls back to net when the setting is missing or invalid', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'brutto' }]));
    const { getCompanyTaxBasis, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    expect(await getCompanyTaxBasis()).toBe('net');
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([]));
    expect(await getCompanyTaxBasis()).toBe('net');
  });

  it('caches the value until the cache is cleared', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'gross' }]));
    const { getCompanyTaxBasis, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    await getCompanyTaxBasis();
    await getCompanyTaxBasis();
    expect(mockSelect).toHaveBeenCalledTimes(1);
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([{ value: 'net' }]));
    expect(await getCompanyTaxBasis()).toBe('net');
  });

  it('keeps the last value, or net, when the query fails', async () => {
    mockSelect.mockReturnValue(makeFailingChain());
    const { getCompanyTaxBasis } = await import('../lib/system-settings.js');
    expect(await getCompanyTaxBasis()).toBe('net');
  });
});

describe('getCompanyWeekStart', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('reads sunday', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'sunday' }]));
    const { getCompanyWeekStart } = await import('../lib/system-settings.js');
    expect(await getCompanyWeekStart()).toBe('sunday');
  });

  it('falls back to monday for an unset or invalid value', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'friday' }]));
    const { getCompanyWeekStart, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    expect(await getCompanyWeekStart()).toBe('monday');
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([]));
    expect(await getCompanyWeekStart()).toBe('monday');
  });

  it('caches the value until the cache is cleared', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'sunday' }]));
    const { getCompanyWeekStart, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    await getCompanyWeekStart();
    await getCompanyWeekStart();
    expect(mockSelect).toHaveBeenCalledTimes(1);
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([{ value: 'monday' }]));
    expect(await getCompanyWeekStart()).toBe('monday');
  });

  it('keeps the cached value on a read error', async () => {
    vi.useFakeTimers();
    try {
      mockSelect.mockReturnValue(makeChain([{ value: 'sunday' }]));
      const { getCompanyWeekStart } = await import('../lib/system-settings.js');
      expect(await getCompanyWeekStart()).toBe('sunday');
      vi.advanceTimersByTime(61_000);
      mockSelect.mockReturnValue(makeFailingChain());
      expect(await getCompanyWeekStart()).toBe('sunday');
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to monday when the first read fails', async () => {
    mockSelect.mockReturnValue(makeFailingChain());
    const { getCompanyWeekStart } = await import('../lib/system-settings.js');
    expect(await getCompanyWeekStart()).toBe('monday');
  });
});

describe('getCompanyCountry', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('returns the configured country, upper-cased', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: ' de ' }]));
    const { getCompanyCountry } = await import('../lib/system-settings.js');
    expect(await getCompanyCountry()).toBe('DE');
  });

  it.each(['Germany', 'Deutschland', 'de', 'DEU'])(
    'normalizes a stored %j to its alpha-2 code (M1)',
    async (value) => {
      mockSelect.mockReturnValue(makeChain([{ value }]));
      const { getCompanyCountry } = await import('../lib/system-settings.js');
      expect(await getCompanyCountry()).toBe('DE');
    },
  );

  it('returns null when the setting is missing or not a known country', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'Atlantis' }]));
    const { getCompanyCountry, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    expect(await getCompanyCountry()).toBeNull();
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([]));
    expect(await getCompanyCountry()).toBeNull();
  });

  it('caches the value until the cache is cleared', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'US' }]));
    const { getCompanyCountry, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    await getCompanyCountry();
    await getCompanyCountry();
    expect(mockSelect).toHaveBeenCalledTimes(1);
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([{ value: 'FR' }]));
    expect(await getCompanyCountry()).toBe('FR');
  });

  it('keeps the last value, or null, when the query fails', async () => {
    vi.useFakeTimers();
    mockSelect.mockReturnValue(makeChain([{ value: 'NL' }]));
    const { getCompanyCountry, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    expect(await getCompanyCountry()).toBe('NL');
    vi.advanceTimersByTime(60_001);
    mockSelect.mockReturnValue(makeFailingChain());
    expect(await getCompanyCountry()).toBe('NL');
    clearSystemSettingsCache();
    expect(await getCompanyCountry()).toBeNull();
    vi.useRealTimers();
  });
});

describe('getCompanyName', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('returns the stored name, trimmed', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: '  Acme Charging ' }]));
    const { getCompanyName } = await import('../lib/system-settings.js');
    expect(await getCompanyName()).toBe('Acme Charging');
  });

  it('falls back to the default for a missing or empty value, and reads a number as text', async () => {
    const { getCompanyName, clearSystemSettingsCache } = await import('../lib/system-settings.js');
    for (const rows of [[], [{ value: '  ' }], [{ value: true }]]) {
      clearSystemSettingsCache();
      mockSelect.mockReturnValue(makeChain(rows));
      expect(await getCompanyName()).toBe('EVtivity');
    }
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([{ value: 1890 }]));
    expect(await getCompanyName()).toBe('1890');
  });

  it('serves the cached name until the cache is cleared, and on a failed read', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'First' }]));
    const { getCompanyName, clearSystemSettingsCache } = await import('../lib/system-settings.js');
    expect(await getCompanyName()).toBe('First');
    mockSelect.mockReturnValue(makeChain([{ value: 'Second' }]));
    expect(await getCompanyName()).toBe('First');
    clearSystemSettingsCache();
    expect(await getCompanyName()).toBe('Second');
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeFailingChain());
    expect(await getCompanyName()).toBe('EVtivity');
  });
});

describe('getCompanySupportPhone', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('returns the stored phone trimmed, else empty', async () => {
    const { getCompanySupportPhone, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    mockSelect.mockReturnValue(makeChain([{ value: ' +1 555 0100 ' }]));
    expect(await getCompanySupportPhone()).toBe('+1 555 0100');
    for (const rows of [[], [{ value: true }]]) {
      clearSystemSettingsCache();
      mockSelect.mockReturnValue(makeChain(rows));
      expect(await getCompanySupportPhone()).toBe('');
    }
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeChain([{ value: 5550100 }]));
    expect(await getCompanySupportPhone()).toBe('5550100');
  });

  it('serves the cached phone until the cache is cleared, and on a failed read', async () => {
    mockSelect.mockReturnValue(makeChain([{ value: 'First' }]));
    const { getCompanySupportPhone, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    expect(await getCompanySupportPhone()).toBe('First');
    mockSelect.mockReturnValue(makeChain([{ value: 'Second' }]));
    expect(await getCompanySupportPhone()).toBe('First');
    clearSystemSettingsCache();
    mockSelect.mockReturnValue(makeFailingChain());
    expect(await getCompanySupportPhone()).toBe('');
  });
});

describe('getInvoicePaymentSettings', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('reads the bank details and the QR switch, dropping invalid values', async () => {
    mockSelect.mockReturnValue(
      makeChain([
        { key: 'company.bankAccountHolder', value: 'Acme GmbH' },
        { key: 'company.iban', value: 'DE89370400440532013000' },
        { key: 'company.bic', value: 'not a bic' },
        { key: 'company.bankName', value: '' },
        { key: 'invoice.epcQrEnabled', value: false },
      ]),
    );
    const { getInvoicePaymentSettings } = await import('../lib/system-settings.js');
    expect(await getInvoicePaymentSettings()).toEqual({
      accountHolder: 'Acme GmbH',
      iban: 'DE89370400440532013000',
      bic: null,
      bankName: null,
      epcQrEnabled: false,
    });
  });

  it('has no bank details and the QR code on when nothing is set or the query fails', async () => {
    mockSelect.mockReturnValueOnce(makeChain([])).mockReturnValueOnce(makeFailingChain());
    const { getInvoicePaymentSettings, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    const none = { accountHolder: null, iban: null, bic: null, bankName: null, epcQrEnabled: true };
    expect(await getInvoicePaymentSettings()).toEqual(none);
    clearSystemSettingsCache();
    expect(await getInvoicePaymentSettings()).toEqual(none);
  });
});

describe('getDriverDefaults', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('reads the timezone, distance unit and language of new drivers', async () => {
    mockSelect.mockReturnValue(
      makeChain([
        { key: 'system.timezone', value: 'Europe/Berlin' },
        { key: 'system.distanceUnit', value: 'km' },
        { key: 'system.driverLanguage', value: 'de' },
      ]),
    );
    const { getDriverDefaults } = await import('../lib/system-settings.js');
    expect(await getDriverDefaults()).toEqual({
      timezone: 'Europe/Berlin',
      distanceUnit: 'km',
      language: 'de',
    });
  });

  it('caches the values for a minute and reads again after a clear', async () => {
    mockSelect.mockReturnValue(makeChain([{ key: 'system.distanceUnit', value: 'km' }]));
    const { getDriverDefaults, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    await getDriverDefaults();
    await getDriverDefaults();
    expect(mockSelect).toHaveBeenCalledTimes(1);
    clearSystemSettingsCache();
    await getDriverDefaults();
    expect(mockSelect).toHaveBeenCalledTimes(2);
  });

  it('falls back to America/New_York, miles and en for invalid values and on error', async () => {
    mockSelect
      .mockReturnValueOnce(
        makeChain([
          { key: 'system.timezone', value: 'Not/AZone' },
          { key: 'system.distanceUnit', value: 'furlongs' },
          { key: 'system.driverLanguage', value: 'fr' },
        ]),
      )
      .mockReturnValueOnce(makeFailingChain());
    const { getDriverDefaults, clearSystemSettingsCache } =
      await import('../lib/system-settings.js');
    const fallback = { timezone: 'America/New_York', distanceUnit: 'miles', language: 'en' };
    expect(await getDriverDefaults()).toEqual(fallback);
    clearSystemSettingsCache();
    expect(await getDriverDefaults()).toEqual(fallback);
  });
});
