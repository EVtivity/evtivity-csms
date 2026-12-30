// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OcppLogTable, type OcppLogEntry } from '../OcppLogTable';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const entry = (id: number, direction: OcppLogEntry['direction']): OcppLogEntry => ({
  id,
  direction,
  messageType: 4,
  messageId: `m${String(id)}`,
  action: 'GetLocalListVersion',
  payload: null,
  errorCode: 'InternalError',
  errorDescription: null,
  createdAt: '2026-12-29T08:39:04Z',
});

// The arrow is a picture: without the text a screen reader reads "CSMS Station" for both ways.
it('says in words which way a message went', () => {
  render(
    <OcppLogTable
      title="Log"
      entries={[entry(1, 'inbound'), entry(2, 'outbound')]}
      page={1}
      totalPages={1}
      onPageChange={vi.fn()}
      timezone="America/New_York"
      emptyMessage="None"
    />,
  );
  const cell = (id: number) =>
    screen
      .getByTestId(`ocpp-log-row-${String(id)}`)
      .querySelectorAll('td')[1]
      ?.querySelector('.sr-only');
  expect(cell(1)?.textContent).toBe('sites.layoutView.liveOcpp.fromStation');
  expect(cell(2)?.textContent).toBe('sites.layoutView.liveOcpp.toStation');
});
