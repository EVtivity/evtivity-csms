// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';

// A second press while the first write runs sends it again: a second email, a second command to a
// station. So whoever starts a mutation reads its `isPending` and turns the button off. The ones that
// do not are listed here, each with the reason why a second press does no harm.
//
// Not seen here: a write outside `useMutation`. It sets a state such as `setSending(true)` before its
// first `await`, and its button is `disabled` by it.

const CLOSES = 'its window closes on the press, so there is no button for a second one';
const SAME = 'sends the same value again: nothing is sent to a person and nothing is added';

const ALLOWED: Record<string, string> = {
  'CaseInfoSidebar.tsx deleteAttachmentMutation': CLOSES,
  'ConnectorStatus.tsx assignNewEvseUnitMutation':
    'started by the answer of the new EVSE, not by a press',
  'ConnectorStatus.tsx deleteConnectorMutation': CLOSES,
  'ConnectorStatus.tsx deleteEvseMutation': CLOSES,
  'ConnectorStatus.tsx refreshStatusMutation': 'its button is off through refreshingEvseId',
  'GeneratedReportsTab.tsx deleteMutation': CLOSES,
  'InsightCard.tsx decide': 'handed on whole: InsightAction.tsx reads it',
  'NeviComplianceTab.tsx createMutation': 'read as activeMutation',
  'NeviComplianceTab.tsx deleteMutation': CLOSES,
  'NeviComplianceTab.tsx updateMutation': 'read as activeMutation',
  'PaymentSettings.tsx sitePaymentToggleMutation': SAME,
  'RoamingLocations.tsx toggleMutation': SAME,
  'SchedulesTab.tsx deleteMutation': CLOSES,
  'SchedulesTab.tsx runNowMutation': 'its button is off through runningId',
  'SiteMaintenanceTab.tsx cancelMutation': CLOSES,
  'StationBody.tsx priorityMutation': SAME,
  'StationImages.tsx setMainMutation': SAME,
  'StationImages.tsx updateMutation': SAME,
  'StationLimitSettingsForm.tsx minPowerMutation': SAME,
  'SupportCaseDetail.tsx addSessionMutation': 'the result list closes on the pick',
  'SupportCaseDetail.tsx removeSessionMutation': CLOSES,
  'TokenDetailsTab.tsx deleteMutation': CLOSES,
  'use-dashboard-layout.ts saveMutation': SAME,
  'use-sim-refresh.ts refresh': 'handed on whole: SimRefreshControls.tsx reads it',
};

const SOURCES: Record<string, string> = import.meta.glob('../../**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

function unread(sources: Record<string, string>): string[] {
  const files = Object.entries(sources).filter(
    ([file]) => !file.includes('.test.') && !file.includes('__tests__'),
  );
  // Our own hooks that hand a mutation on: whoever calls them reads it.
  const hooks = files.flatMap(([, text]) =>
    [...text.matchAll(/function (use\w+)(?:(?!\n}\n)[^])*?\n {2}return useMutation\b/g)].map(
      (m) => m[1],
    ),
  );
  const start = new RegExp(`const (\\w+) = (?:${['useMutation', ...hooks].join('|')})\\b`, 'g');
  return files.flatMap(([file, text]) =>
    [...text.matchAll(start)]
      .map((m) => m[1] ?? '')
      .filter(
        (name) =>
          !new RegExp(`\\b${name}\\.isPending\\b|\\bisPending\\b[^;]*} = ${name}\\b`).test(text),
      )
      .map((name) => `${file.replace(/^.*\//, '')} ${name}`),
  );
}

it('every mutation has a reader of its running state, or a reason', () => {
  const found = unread(SOURCES);
  expect(found.filter((name) => ALLOWED[name] == null)).toEqual([]);
  expect(Object.keys(ALLOWED).filter((name) => !found.includes(name))).toEqual([]);
});

it('names a new one', () => {
  const page = 'const send = useMutation({ mutationFn });\nsend.mutate();';
  expect(unread({ 'Page.tsx': page })).toEqual(['Page.tsx send']);
  expect(unread({ 'Page.tsx': `${page}\nbusy = send.isPending;` })).toEqual([]);
});
