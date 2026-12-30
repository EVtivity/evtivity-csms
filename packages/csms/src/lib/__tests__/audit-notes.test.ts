// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { createInstance, type TFunction } from 'i18next';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';

vi.mock('@/lib/formatting', () => ({
  formatCents: (cents: number, currency: string) => `${(cents / 100).toFixed(2)} ${currency}`,
  formatDecimal: (value: string) => value,
}));

import { auditEntryNote, auditNote } from '../audit-notes';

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

  it.each([
    ['sim_attached (hologram)', 'SIM attached (Hologram)'],
    ['sim_attached (none)', 'SIM attached'],
    ['sim_detached', 'SIM detached'],
    ['sim_detached (1nce)', 'SIM detached (1NCE)'],
    ['sim_attachment_confirmed (hologram)', 'SIM confirmed for this station (Hologram)'],
    ['data_plan_changed', 'Data plan changed'],
    ['bad_password', 'Wrong password'],
    ['webauthn_unknown_credential', 'Unknown passkey'],
    ['cascade from pricing_group pgr_1', 'Changed with its pricing group'],
  ])('shows the key %j as a text', (note, text) => {
    expect(auditNote(t, note)).toBe(text);
  });

  it.each([
    ['ClearCache (Rejected)', 'ClearCache: The station rejected the command.'],
    ['ClearCache (Accepted)', 'ClearCache: The station accepted the command.'],
    // Earlier versions wrote `accepted` for every answer, also a refusal.
    ['ClearCache (accepted)', 'ClearCache: The station answered the command.'],
    ['GetReport (timeout)', 'GetReport: The station did not answer in time.'],
    ['Reset (error: Socket closed)', 'Reset: Socket closed'],
    ['Reset (error: No response within 35s)', 'Reset: The station did not answer in time.'],
    [
      'Reset (error: CALLERROR InternalError: busy)',
      'Reset: The station could not carry out the command. Reason the station gave: busy',
    ],
    ['CALLERROR NotSupported: ', 'The station does not support this command.'],
    [
      'ClearDisplayMessage (queued (station offline))',
      'ClearDisplayMessage: The station is offline. The command is sent when the station connects again.',
    ],
    [
      'SetVariables (PartlyAccepted)',
      'SetVariables: The station accepted only a part of the command.',
    ],
    [
      'RequestStopTransaction (Rejected), ghost session end requested',
      'RequestStopTransaction: The station rejected the command. EVtivity ends the session itself.',
    ],
    ['SimNetworkReset (accepted)', 'The SIM provider accepted the network reset.'],
  ])('says for %j what became of the command', (note, text) => {
    expect(auditNote(t, note)).toBe(text);
  });

  it.each([
    [
      'Config template "Night "A"" pushed (1 of 2 accepted)',
      'Configuration template "Night "A"" sent: 1 of 2 settings accepted',
    ],
    [
      'Config template ctm_abc pushed (0 of 2 accepted)',
      'Configuration template sent: 0 of 2 settings accepted',
    ],
    ['Charging profile template "Peak" pushed', 'Charging profile template "Peak" sent'],
    ['Duplicated from "Peak"', 'Copy of "Peak"'],
    ['Duplicated from cpt_abc', 'Copy of another template'],
  ])('names the template of %j, never its id', (note, text) => {
    expect(auditNote(t, note)).toBe(text);
  });

  it.each([
    [
      'Setup code used from 10.1.2.3: the controller got its settings and a new password, and its certificates ended',
      'Setup code used from 10.1.2.3. The controller got its settings and a new password, and a controller with the old password was disconnected. Its former certificates are no longer valid.',
    ],
    [
      'Setup code created, valid until 2026-12-30T01:02:03.000Z',
      'Setup code created, valid for 24 hours',
    ],
    [
      'LCCertificate request 7 signed by the operator CA',
      'Certificate signed by the Local Controller CA',
    ],
    ['LCCertificate request 7 signed by the operator', 'Signed certificate uploaded'],
    [
      'LCCertificate replacement requested: unreachable',
      'New certificate requested. The controller did not answer.',
    ],
    [
      'Local Controller CA installed on members: 2 accepted, 1 rejected, 3 unreachable',
      'Local Controller CA sent to the members: 2 accepted it, 1 refused it, 3 did not answer',
    ],
    [
      'Controller update to https://x.example/a.bin requested, installing even while members charge: accepted',
      'Update of the controller requested: https://x.example/a.bin',
    ],
  ])('says %j without internal names', (note, text) => {
    expect(auditNote(t, note)).toBe(text);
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
    ['free-vend enabled', 'Kostenloses Laden eingeschaltet'],
    ['free-vend disabled', 'Kostenloses Laden ausgeschaltet'],
    ['CSV import', 'CSV-Import'],
    ['site simulation started', 'Standortsimulation gestartet'],
    ['site simulation stopped', 'Standortsimulation beendet'],
    ['AI insights suppressed', 'KI-Erkenntnisse unterdrückt'],
    ['AI insights resumed', 'KI-Erkenntnisse fortgesetzt'],
  ])('shows the site note %j in the language of the user', (note, text) => {
    expect(auditNote(translate(de), note)).toBe(text);
  });
});

describe('auditEntryNote', () => {
  const entry = (before: unknown, after: unknown, notes: string | null = null) => ({
    notes,
    before,
    after,
  });

  it('names the one switch an entry without a note changed, with its new value', () => {
    expect(
      auditEntryNote(
        t,
        entry(
          { reservationsEnabled: true, model: 'M', updatedAt: '1' },
          { reservationsEnabled: false, model: 'M', updatedAt: '2' },
        ),
      ),
    ).toBe('Reservations: No');
  });

  it('names every field of a larger edit without their values', () => {
    expect(
      auditEntryNote(
        t,
        entry(
          { reservationsEnabled: true, freeVendEnabled: false },
          { reservationsEnabled: false, freeVendEnabled: true },
        ),
      ),
    ).toBe('Reservations, Free Vend');
  });

  it('says what a reservation became, and why', () => {
    expect(
      auditEntryNote(
        t,
        entry({ status: 'active' }, { status: 'expired', reason: 'expired_no_show' }),
      ),
    ).toBe('Status: Expired, Reason: Expired (no-show)');
    expect(auditNote(t, 'station offline')).toBe('The station went offline');
    expect(auditNote(t, 'billed to the driver')).toBe('Billed to the driver');
  });

  it('names the new priority and the new category of a support case in words', () => {
    expect(auditEntryNote(t, entry({ priority: 'medium' }, { priority: 'high' }))).toBe(
      'Priority: High',
    );
    expect(
      auditEntryNote(t, entry({ category: 'general_inquiry' }, { category: 'connector_damage' })),
    ).toBe('Category: Connector Damage');
  });

  it('leaves out what the action says already and names a saved revision by its number', () => {
    expect(auditEntryNote(t, entry({ archivedAt: null }, { archivedAt: '2026-12-29' }))).toBe('-');
    expect(
      auditEntryNote(
        t,
        entry({ revisionId: 'itr_a', name: 'A' }, { revisionId: 'itr_b', name: 'A', revision: 2 }),
      ),
    ).toBe('Revision 2');
  });

  it('keeps a stored note, and "-" when nothing says what changed', () => {
    expect(auditEntryNote(t, entry({ a: 1 }, { a: 2 }, 'Station blocked'))).toBe('Station blocked');
    expect(auditEntryNote(t, entry(null, { a: 1 }))).toBe('-');
    expect(auditEntryNote(t, entry({ updatedAt: '1' }, { updatedAt: '2' }))).toBe('-');
  });
});

describe('the notes of a template push', () => {
  it('count the stations in the language of the user', async () => {
    const i18n = createInstance({
      lng: 'de',
      resources: { de: { translation: de }, en: { translation: en } },
    });
    await i18n.init();
    expect(auditNote(i18n.t, 'Pushed to 1 station(s)')).toBe('An 1 Station gesendet');
    expect(auditNote(i18n.t, 'Cleared from 3 station(s)')).toBe('Von 3 Stationen entfernt');
    await i18n.changeLanguage('en');
    expect(auditNote(i18n.t, 'Cleared from 1 station(s)')).toBe('Removed from 1 station');
  });
});

describe('the note of the functions of a Local Controller', () => {
  it('names them as the page of the controller does', async () => {
    const i18n = createInstance({ lng: 'de', resources: { de: { translation: de } } });
    await i18n.init();
    const { names } = de.localControllers.functions;
    expect(
      auditNote(
        i18n.t,
        'Local controller functions set to AuthorizationCache,LocalAuthorizationList: accepted',
      ),
    ).toBe(
      de.audit.stationNotes.functionsSet.replace(
        '{{ref}}',
        `${names.AuthorizationCache}, ${names.LocalAuthorizationList}`,
      ),
    );
  });
});
