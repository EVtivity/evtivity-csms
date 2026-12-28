// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';

const ask = vi.fn<(what: string) => void>();

/** A panel that asks for its data when it mounts. */
function Panel({ name }: { name: string }): React.JSX.Element {
  useEffect(() => {
    ask(name);
  }, [name]);
  return <p>{name}</p>;
}

function Page({ tab, canReadAudit }: { tab: string; canReadAudit: boolean }): React.JSX.Element {
  return (
    <Tabs value={tab} onValueChange={() => undefined}>
      <TabsList>
        {['details', 'metrics'].map((value) => (
          <TabsTrigger key={value} value={value}>
            {value}
          </TabsTrigger>
        ))}
        {canReadAudit && <TabsTrigger value="history">history</TabsTrigger>}
      </TabsList>
      <TabsContent value="details">
        <Panel name="details" />
      </TabsContent>
      <TabsContent value="history">
        <Panel name="history" />
      </TabsContent>
    </Tabs>
  );
}

afterEach(() => {
  cleanup();
  ask.mockReset();
});

describe('a link to a tab the person is not offered', () => {
  it('opens the first tab and never asks for the data of the other', () => {
    render(<Page tab="history" canReadAudit={false} />);
    expect(screen.getByRole('tabpanel').textContent).toBe('details');
    expect(ask.mock.calls).toEqual([['details']]);
  });

  it('opens the tab for someone who is', () => {
    render(<Page tab="history" canReadAudit />);
    expect(screen.getByRole('tabpanel').textContent).toBe('history');
    expect(ask.mock.calls).toEqual([['history']]);
  });
});
