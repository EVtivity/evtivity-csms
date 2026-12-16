// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { Activity, PlugZap } from 'lucide-react';
import { Timeline, TimelineGroup, TimelineItem } from '@/components/ui/timeline';

afterEach(() => {
  cleanup();
});

describe('Timeline', () => {
  it('renders each day under its heading with the items in order', () => {
    render(
      <Timeline data-testid="list">
        <TimelineGroup heading="Thursday" testId="day">
          <TimelineItem time="10:00" icon={PlugZap} tone="success" title="Connected" testId="a" />
          <TimelineItem
            time="08:00"
            icon={Activity}
            tone="info"
            title="Data Session"
            detail="1h 30m · 2 KB"
            badges={<span>SIM</span>}
            testId="b"
          />
        </TimelineGroup>
        <TimelineGroup testId="day">
          <TimelineItem icon={Activity} tone="muted" title="Not fetched" testId="c" />
        </TimelineGroup>
      </Timeline>,
    );
    const days = screen.getAllByTestId('day');
    expect(days).toHaveLength(2);
    expect(within(days[0] as HTMLElement).getByRole('heading', { level: 4 }).textContent).toBe(
      'Thursday',
    );
    expect(within(days[1] as HTMLElement).queryByRole('heading')).toBeNull();
    const items = within(days[0] as HTMLElement).getAllByRole('listitem');
    expect(items.map((i) => i.dataset['testid'])).toEqual(['a', 'b']);
  });

  it('shows the time, the kind icon on its tone, the title, badges and the muted detail', () => {
    render(
      <Timeline>
        <TimelineGroup heading="Day">
          <TimelineItem
            time="08:00"
            icon={Activity}
            tone="info"
            title="Data Session"
            detail="2 KB"
            badges={<span>SIM</span>}
            action={<button type="button">Fetch</button>}
          />
        </TimelineGroup>
      </Timeline>,
    );
    const item = screen.getByTestId('timeline-item');
    expect(within(item).getByTestId('timeline-item-time').textContent).toBe('08:00');
    expect(item.querySelector('[data-tone="info"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(within(item).getByText('Data Session')).toBeTruthy();
    expect(within(item).getByText('SIM')).toBeTruthy();
    expect(within(item).getByText('2 KB').className).toContain('text-muted-foreground');
    expect(within(item).getByRole('button', { name: 'Fetch' })).toBeTruthy();
  });
});
