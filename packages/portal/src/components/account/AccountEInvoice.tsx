// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Checkbox } from '@/components/ui/checkbox';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { SavedMessage } from '@/components/saved-message';

interface PortalMe {
  einvoiceOptIn?: boolean;
}

/** The driver's opt-in to an e-invoice with each of their invoices. */
export function AccountEInvoice(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['portal-driver-billing'],
    queryFn: () => api.get<PortalMe>('/v1/portal/auth/me'),
    staleTime: 60_000,
  });
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const optIn = data?.einvoiceOptIn;

  async function save(next: boolean): Promise<void> {
    setMessage('');
    setSaved(false);
    setSaving(true);
    try {
      await api.patch('/v1/portal/driver/einvoice', { einvoiceOptIn: next });
      await queryClient.invalidateQueries({ queryKey: ['portal-driver-billing'] });
      setSaved(true);
    } catch (err) {
      setMessage(getErrorMessage(err, t, 'einvoice.updateFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <hr className="border-border" />
      <div className="space-y-3" data-testid="account-einvoice">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{t('einvoice.title')}</h3>
          <p className="text-xs text-muted-foreground">{t('einvoice.description')}</p>
        </div>
        <label htmlFor="einvoice-opt-in" className="flex items-start gap-2 text-sm">
          <Checkbox
            id="einvoice-opt-in"
            checked={optIn === true}
            disabled={optIn == null || saving}
            onChange={(e) => void save(e.target.checked)}
          />
          <span>{t('einvoice.optIn')}</span>
        </label>
        <p className="text-xs text-muted-foreground">{t('einvoice.help')}</p>
        {saved && <SavedMessage>{t('einvoice.updated')}</SavedMessage>}
        {message !== '' && <p className="text-sm text-destructive">{message}</p>}
      </div>
    </>
  );
}
