// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ db: {} }));

import {
  countDriversAsked,
  documentAfterChange,
  type AcceptanceGroup,
} from '../lib/legal-publish-impact.js';
import type { LegalDocumentState } from '@evtivity/lib/legal-acceptance';

const TERMS: LegalDocumentState = {
  key: 'terms_of_service',
  requirement: 'accept',
  current: { id: 'ldv_3', number: 3, renewalFloor: 2 },
};

// Active drivers grouped by the newest version of the document they answered (and agreed to).
function group(
  answered: number | null,
  drivers: number,
  accepted: number | null = answered,
): AcceptanceGroup {
  return { answered, accepted, drivers };
}
const GROUPS = [group(null, 5), group(1, 4), group(2, 3), group(3, 2)];

describe('publish impact', () => {
  it('asks every active driver for a version that requires renewal', () => {
    const state = documentAfterChange(TERMS, { kind: 'publish', requiresRenewal: true });
    expect(state.current).toEqual({ id: 'next', number: 4, renewalFloor: 4 });
    expect(countDriversAsked(state, GROUPS)).toBe(14);
  });

  it('asks only the drivers who already owe it for a minor change', () => {
    const state = documentAfterChange(TERMS, { kind: 'publish', requiresRenewal: false });
    expect(state.current?.renewalFloor).toBe(2);
    // Never answered (5) and answered only version 1, before the floor (4).
    expect(countDriversAsked(state, GROUPS)).toBe(9);
  });

  it('asks everyone for a first version, whatever the renewal choice', () => {
    const empty: LegalDocumentState = { ...TERMS, current: null };
    const state = documentAfterChange(empty, { kind: 'publish', requiresRenewal: false });
    expect(state.current).toEqual({ id: 'next', number: 1, renewalFloor: 1 });
    expect(countDriversAsked(state, [group(null, 7)])).toBe(7);
  });

  it('asks the drivers without an answer at the floor when the requirement leaves none', () => {
    const none: LegalDocumentState = { ...TERMS, requirement: 'none' };
    expect(
      countDriversAsked(
        documentAfterChange(none, { kind: 'publish', requiresRenewal: true }),
        GROUPS,
      ),
    ).toBe(0);
    const state = documentAfterChange(none, { kind: 'requirement', requirement: 'acknowledge' });
    expect(state.requirement).toBe('acknowledge');
    expect(countDriversAsked(state, GROUPS)).toBe(9);
  });

  it('asks nobody when the requirement becomes none', () => {
    const state = documentAfterChange(TERMS, { kind: 'requirement', requirement: 'none' });
    expect(countDriversAsked(state, GROUPS)).toBe(0);
  });

  it('asks the drivers who only acknowledged when the requirement becomes accept (OD-10)', () => {
    const acknowledge: LegalDocumentState = { ...TERMS, requirement: 'acknowledge' };
    // 6 drivers acknowledged version 3 and never agreed; 2 agreed to version 3.
    const groups = [group(3, 6, null), group(3, 2)];
    const toAccept = documentAfterChange(acknowledge, {
      kind: 'requirement',
      requirement: 'accept',
    });
    expect(countDriversAsked(toAccept, groups)).toBe(6);
    // Lowering accept to acknowledge or none asks nobody who answered.
    const toAcknowledge = documentAfterChange(TERMS, {
      kind: 'requirement',
      requirement: 'acknowledge',
    });
    expect(countDriversAsked(toAcknowledge, groups)).toBe(0);
  });

  it('counts the drivers a document brought back from the archive would ask (L6)', () => {
    const state = documentAfterChange(TERMS, { kind: 'unarchive' });
    expect(state).toEqual(TERMS);
    expect(countDriversAsked(state, GROUPS)).toBe(9);
  });
});
