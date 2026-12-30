// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every status the database can hold has a name for the PDF reports in all five languages.

import { describe, expect, it } from 'vitest';
import { paymentStatusEnum, sessionStatusEnum } from '@evtivity/database';
import { UI_LANGUAGES } from '@evtivity/lib/languages';
import { getReportLabels } from '@evtivity/lib/report-labels';

describe.each(UI_LANGUAGES)('names of stored codes in %s', (language) => {
  const { values } = getReportLabels(language);
  it.each([
    ['payment statuses', values.paymentStatuses, paymentStatusEnum.enumValues],
    ['session statuses', values.sessionStatuses, sessionStatusEnum.enumValues],
    ['port statuses of an outage', values.portStatuses, ['faulted', 'unavailable']],
  ])('%s', (_, names, codes) => {
    expect(Object.keys(names).sort()).toEqual([...codes].sort());
    for (const [code, name] of Object.entries(names)) expect(name).not.toBe(code);
  });
});
