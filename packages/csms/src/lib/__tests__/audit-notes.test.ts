// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';

vi.mock('@/lib/formatting', () => ({
  formatCents: (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`,
  formatDecimal: (value: string) => value,
}));

import { auditNote } from '../audit-notes';

const translate = (locale: unknown): TFunction =>
  ((key: string, values: Record<string, string> = {}): string => {
    let text: unknown = locale;
    for (const part of key.split('.')) text = (text as Record<string, unknown>)[part];
    return String(text).replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '');
  }) as unknown as TFunction;
const t = translate(en);

describe('auditNote', () => {
  it.each([
    ['load management configuration created', 'Load management set up'],
    ['load management configuration updated', 'Load management settings changed'],
    ['2.34 USD from payment rpy_abc', '2.34 USD assigned from a received payment'],
    ['2.34 USD to invoice INV-1', '2.34 USD assigned to invoice INV-1'],
    ['no-show fee 5.95 EUR, payment record 12', 'No-show fee of 5.95 EUR charged'],
    ['30.00 USD refunded, reference REF-30', '30.00 USD refunded, reference REF-30'],
    ['30.00 USD refunded', '30.00 USD refunded'],
    // Notes of earlier versions hold cents, some without a currency.
    ['234 from payment rpy_abc', '2.34 assigned from a received payment'],
    ['cancellation fee 595 USD, payment record 9', 'Cancellation fee of 5.95 USD charged'],
    [
      'Prepaid debit of 1200 for session ses_1',
      '12.00 taken from the prepaid balance for session ses_1',
    ],
    [
      '234 to invoice INV-1, another payer confirmed',
      '2.34 assigned to invoice INV-1 (the payment came from another payer, confirmed)',
    ],
  ])('reads %j as money', (note, text) => {
    expect(auditNote(t, note)).toBe(text);
  });

  it.each([
    ['Station approved', 'Station genehmigt'],
    ['Station credentials rotated', 'Zugangsdaten der Station erneuert'],
    ['Member OP-16 added', 'Mitglied OP-16 hinzugefügt'],
    [
      'Left local controller OP-LC-1 (manual, password changed)',
      'Lokalen Controller OP-LC-1 verlassen',
    ],
    [
      'Security profile set to 2 (station offline)',
      'Sicherheitsprofil auf 2 gesetzt (Station offline)',
    ],
  ])('shows the station note %j in the language of the user', (note, text) => {
    expect(auditNote(translate(de), note)).toBe(text);
  });

  it('leaves every other note as it is', () => {
    expect(auditNote(t, 'Duplicate payment')).toBe('Duplicate payment');
  });

  it.each([
    ['site type changed', 'Standorttyp geändert'],
    ['charger placement changed', 'Platzierung der Ladestationen geändert'],
    ['carbon-region updated', 'CO₂-Region geändert'],
    ['electricity rate created: Night: low', 'Stromtarif Night: low erstellt'],
    ['electricity rate updated: Night', 'Stromtarif Night aktualisiert'],
    ['electricity rate deleted: Night', 'Stromtarif Night gelöscht'],
    ['stored electricity costs replaced', 'Gespeicherte Stromkosten ersetzt'],
    ['electricity cost recalculated', 'Stromkosten neu berechnet'],
    ['free-vend enabled', 'Freies Laden eingeschaltet'],
    ['free-vend disabled', 'Freies Laden ausgeschaltet'],
    ['CSV import', 'CSV-Import'],
    ['site simulation started', 'Standortsimulation gestartet'],
    ['site simulation stopped', 'Standortsimulation beendet'],
    ['AI insights suppressed', 'KI-Erkenntnisse unterdrückt'],
    ['AI insights resumed', 'KI-Erkenntnisse fortgesetzt'],
  ])('shows the site note %j in the language of the user', (note, text) => {
    expect(auditNote(translate(de), note)).toBe(text);
  });
});
