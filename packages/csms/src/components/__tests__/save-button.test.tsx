// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { SaveButton } from '../save-button';

vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: { permissions: string[] }) => unknown) => select({ permissions: [] }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('SaveButton', () => {
  it.each([undefined, false, true])(
    'takes no second press while it saves (disabled: %s)',
    (disabled) => {
      const onClick = vi.fn();
      render(
        <SaveButton
          access="local"
          type="button"
          isPending
          onClick={onClick}
          {...(disabled != null && { disabled })}
        />,
      );
      const button = screen.getByRole('button', { name: 'common.save' });
      expect(button.hasAttribute('disabled')).toBe(true);
      fireEvent.click(button);
      expect(onClick).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, false, true])(
    'follows the reason of the page while nothing is saved (disabled: %s)',
    (disabled) => {
      render(
        <SaveButton access="local" isPending={false} {...(disabled != null && { disabled })} />,
      );
      expect(screen.getByRole('button').hasAttribute('disabled')).toBe(disabled === true);
    },
  );
});
