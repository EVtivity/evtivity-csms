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

describe('the panel of a tab', () => {
  it('is named by its tab, which points at it, also with two tab groups on a page', () => {
    render(
      <>
        <Page tab="details" canReadAudit />
        <Page tab="history" canReadAudit />
      </>,
    );
    const [first, second] = screen.getAllByRole('tabpanel');
    expect(screen.getAllByRole('tabpanel', { name: 'details' })).toEqual([first]);
    expect(screen.getAllByRole('tabpanel', { name: 'history' })).toEqual([second]);
    const selected = screen.getAllByRole('tab', { selected: true });
    expect(selected.map((tab) => tab.getAttribute('aria-controls'))).toEqual([
      first?.id,
      second?.id,
    ]);
    // The panels of the other tabs are not on the page.
    expect(document.querySelectorAll('[aria-controls]')).toHaveLength(2);
  });
});

describe('a strip whose pages are no panels (Roaming)', () => {
  it('has tabs that point at nothing', () => {
    render(
      <Tabs value="partners" onValueChange={() => undefined}>
        <TabsList>
          <TabsTrigger value="partners">partners</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    expect(screen.getByRole('tab', { selected: true }).hasAttribute('aria-controls')).toBe(false);
  });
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
