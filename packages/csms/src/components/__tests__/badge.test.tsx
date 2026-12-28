// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Badge } from '@/components/ui/badge';

const sources = import.meta.glob<string>('../../**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});

// Every badge text is a translated label. A style that capitalized raw words wrote
// "Waiting On Driver" next to a list that says "Waiting on Driver".
describe('badge texts', () => {
  it('keeps the case of its text', () => {
    render(<Badge>Waiting on Driver</Badge>);
    expect(screen.getByText('Waiting on Driver').className).not.toContain('capitalize');
  });

  it('shows no stored status as it is', () => {
    const raw = Object.entries(sources)
      .filter(([file]) => !file.includes('__tests__'))
      .flatMap(([file, text]) =>
        [...text.matchAll(/<Badge\b[^]*?<\/Badge>/g)]
          .map((m) => m[0].replace(/\s+/g, ' '))
          .filter((b) => /> ?\{(?:\w+\??\.)*\w*[sS]tatus(?: \?\? '-')?\} ?<\/Badge>/.test(b))
          .map((b) => `${file}: ${b}`),
      )
      // Translated above the badge, and an HTTP status code.
      .filter((b) => !/SystemInfoDialog|AccessLogs/.test(b));
    expect(Object.keys(sources).length).toBeGreaterThan(300);
    expect(raw).toEqual([]);
  });
});
