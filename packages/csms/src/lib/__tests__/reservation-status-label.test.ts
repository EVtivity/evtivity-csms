// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import i18n, { loadLanguage } from '@/i18n';
import { reservationStatusLabel, reservationStatusTexts } from '../reservation-status-label';

describe('reservationStatusLabel', () => {
  // "La reserva" is feminine, so every status that has a gender ends in a.
  it('names every status of a reservation in the gender of the Spanish word', async () => {
    await loadLanguage('es');
    const t = i18n.getFixedT('es');
    expect(
      ['scheduled', 'active', 'in_use', 'used', 'cancelled', 'expired'].map((status) =>
        reservationStatusLabel(status, t),
      ),
    ).toEqual(['Programada', 'Activa', 'En uso', 'Usada', 'Cancelada', 'Expirada']);
    expect(reservationStatusTexts(t)).toMatchObject({ scheduled: 'Programada' });
  });

  it('shows an unknown status as it is stored', () => {
    expect(reservationStatusLabel('paused', i18n.getFixedT('en'))).toBe('paused');
  });
});
