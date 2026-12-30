// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SECURITY_SEVERITIES } from '@evtivity/lib/security-severity';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { SeverityBadge } from '../severity-badge';

it('gives each severity its own look and red to critical alone', () => {
  const looks = SECURITY_SEVERITIES.map((severity) => {
    const { container } = render(<SeverityBadge severity={severity} />);
    return (container.firstElementChild as HTMLElement).className;
  });
  expect(new Set(looks).size).toBe(SECURITY_SEVERITIES.length);
  expect(looks.filter((look) => look.includes('bg-destructive'))).toHaveLength(1);
});
