// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { InvoiceComplianceNotice } from '../InvoiceComplianceNotice';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('InvoiceComplianceNotice', () => {
  it('stacks the title above the list of problems instead of beside it', () => {
    render(
      <InvoiceComplianceNotice
        problems={['seller_tax_id_missing', 'seller_address_missing']}
        scope="settings"
      />,
    );
    const alert = screen.getByTestId('invoice-compliance-notice');
    const title = screen.getByText('invoices.compliance.settingsTitle');
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const wrapper = title.parentElement;
    expect(wrapper).not.toBe(alert);
    expect(wrapper?.parentElement).toBe(alert);
    for (const item of items) expect(wrapper?.contains(item)).toBe(true);
    expect(alert.className).toContain('items-start');
  });

  it('renders nothing without a problem', () => {
    render(<InvoiceComplianceNotice problems={[]} scope="invoice" />);
    expect(screen.queryByTestId('invoice-compliance-notice')).toBeNull();
  });
});
