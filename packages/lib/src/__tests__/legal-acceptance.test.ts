// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  answerMeetsRequirement,
  legalAcceptanceKind,
  owedLegalDocuments,
  uncoveredLegalDocuments,
  type LegalDocumentState,
} from '../legal-acceptance.js';

function terms(
  requirement: LegalDocumentState['requirement'],
  current: LegalDocumentState['current'],
): LegalDocumentState {
  return { key: 'terms_of_service', requirement, current };
}

const V3_FLOOR_2 = { id: 'ldv_v3', number: 3, renewalFloor: 2 };

describe('owedLegalDocuments', () => {
  it('owes the current version when the driver never answered', () => {
    expect(owedLegalDocuments([terms('accept', V3_FLOOR_2)], [])).toEqual([
      { key: 'terms_of_service', versionId: 'ldv_v3', versionNumber: 3, requirement: 'accept' },
    ]);
  });

  it('counts an answer at the renewal floor or later', () => {
    for (const versionNumber of [2, 3]) {
      expect(
        owedLegalDocuments(
          [terms('accept', V3_FLOOR_2)],
          [{ documentKey: 'terms_of_service', versionNumber, kind: 'accepted' }],
        ),
      ).toEqual([]);
    }
  });

  it('does not count an answer before the renewal floor', () => {
    expect(
      owedLegalDocuments(
        [terms('acknowledge', V3_FLOOR_2)],
        [{ documentKey: 'terms_of_service', versionNumber: 1, kind: 'accepted' }],
      ),
    ).toEqual([
      {
        key: 'terms_of_service',
        versionId: 'ldv_v3',
        versionNumber: 3,
        requirement: 'acknowledge',
      },
    ]);
  });

  it('does not count an answer to the other document', () => {
    expect(
      owedLegalDocuments(
        [terms('accept', V3_FLOOR_2)],
        [{ documentKey: 'privacy_policy', versionNumber: 9, kind: 'accepted' }],
      ),
    ).toHaveLength(1);
  });

  it('owes nothing for a document drivers only see or that has no version', () => {
    expect(owedLegalDocuments([terms('none', V3_FLOOR_2)], [])).toEqual([]);
    expect(owedLegalDocuments([terms('accept', null)], [])).toEqual([]);
  });

  it('treats a floor below 1 as version 1', () => {
    expect(
      owedLegalDocuments(
        [terms('accept', { id: 'ldv_v1', number: 1, renewalFloor: 0 })],
        [{ documentKey: 'terms_of_service', versionNumber: 1, kind: 'accepted' }],
      ),
    ).toEqual([]);
  });

  it('never counts an acknowledgment for an Accept requirement (OD-10, LA-M1)', () => {
    const acknowledged = [
      {
        documentKey: 'terms_of_service' as const,
        versionNumber: 3,
        kind: 'acknowledged' as const,
      },
    ];
    expect(owedLegalDocuments([terms('accept', V3_FLOOR_2)], acknowledged)).toEqual([
      { key: 'terms_of_service', versionId: 'ldv_v3', versionNumber: 3, requirement: 'accept' },
    ]);
    // An Acknowledge requirement takes either kind.
    expect(owedLegalDocuments([terms('acknowledge', V3_FLOOR_2)], acknowledged)).toEqual([]);
    // An agreement to the same version clears the Accept requirement.
    expect(
      owedLegalDocuments(
        [terms('accept', V3_FLOOR_2)],
        [...acknowledged, { documentKey: 'terms_of_service', versionNumber: 3, kind: 'accepted' }],
      ),
    ).toEqual([]);
  });

  it('meets an Accept requirement only with an agreement and Acknowledge with either kind', () => {
    expect(answerMeetsRequirement('accept', 'accepted')).toBe(true);
    expect(answerMeetsRequirement('accept', 'acknowledged')).toBe(false);
    expect(answerMeetsRequirement('acknowledge', 'accepted')).toBe(true);
    expect(answerMeetsRequirement('acknowledge', 'acknowledged')).toBe(true);
  });

  it('decides each document on its own', () => {
    const owed = owedLegalDocuments(
      [
        terms('accept', V3_FLOOR_2),
        {
          key: 'privacy_policy',
          requirement: 'acknowledge',
          current: { id: 'ldv_p1', number: 1, renewalFloor: 1 },
        },
      ],
      [{ documentKey: 'terms_of_service', versionNumber: 3, kind: 'accepted' }],
    );
    expect(owed.map((o) => o.key)).toEqual(['privacy_policy']);
  });

  it('decides a document an operator added by its own key, in the order given', () => {
    const rules: LegalDocumentState = {
      key: 'charging-rules',
      requirement: 'accept',
      current: { id: 'ldv_r1', number: 1, renewalFloor: 1 },
    };
    const owed = owedLegalDocuments(
      [rules, terms('accept', V3_FLOOR_2)],
      // An answer under another key never covers it.
      [{ documentKey: 'charging_rules', versionNumber: 1, kind: 'accepted' }],
    );
    expect(owed.map((o) => o.key)).toEqual(['charging-rules', 'terms_of_service']);
    expect(
      owedLegalDocuments(
        [rules],
        [{ documentKey: 'charging-rules', versionNumber: 1, kind: 'accepted' }],
      ),
    ).toEqual([]);
  });
});

describe('uncoveredLegalDocuments', () => {
  const owed = [
    {
      key: 'terms_of_service',
      versionId: 'ldv_t2',
      versionNumber: 2,
      requirement: 'accept' as const,
    },
    {
      key: 'privacy_policy',
      versionId: 'ldv_p1',
      versionNumber: 1,
      requirement: 'acknowledge' as const,
    },
  ];

  it('is empty when every owed current version is answered', () => {
    expect(
      uncoveredLegalDocuments(owed, [
        { documentKey: 'privacy_policy', versionId: 'ldv_p1' },
        { documentKey: 'terms_of_service', versionId: 'ldv_t2' },
      ]),
    ).toEqual([]);
  });

  it('keeps a document answered with an older version or under another type', () => {
    expect(
      uncoveredLegalDocuments(owed, [
        { documentKey: 'terms_of_service', versionId: 'ldv_t1' },
        { documentKey: 'terms_of_service', versionId: 'ldv_p1' },
      ]).map((d) => d.key),
    ).toEqual(['terms_of_service', 'privacy_policy']);
  });
});

describe('legalAcceptanceKind', () => {
  it('records accept as accepted and acknowledge as acknowledged', () => {
    expect(legalAcceptanceKind('accept')).toBe('accepted');
    expect(legalAcceptanceKind('acknowledge')).toBe('acknowledged');
  });
});
