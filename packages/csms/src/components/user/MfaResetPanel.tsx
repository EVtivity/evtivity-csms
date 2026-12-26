// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import { AccountProofDialog } from './AccountProofDialog';

interface MfaResetPanelProps {
  subject: 'user' | 'driver';
  resetPath: string;
  /** The detail query of the account, read again after the reset. */
  queryKey: readonly string[];
  mfaEnabled: boolean;
  mfaMethod: string | null;
  passkeyCount: number;
  canWrite: boolean;
}

/** The two-factor sign-in of another user or a driver, and its reset for one who lost it. */
export function MfaResetPanel({
  subject,
  resetPath,
  queryKey,
  mfaEnabled,
  mfaMethod,
  passkeyCount,
  canWrite,
}: MfaResetPanelProps): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const methodNames: Record<string, string> = {
    totp: t('auth.mfaMethodTotp'),
    sms: t('auth.mfaMethodSms'),
    email: t('auth.mfaMethodEmail'),
  };
  const methods = [
    ...(mfaEnabled && mfaMethod != null ? [methodNames[mfaMethod] ?? mfaMethod] : []),
    ...(passkeyCount > 0 ? [t('users.mfaPasskeys', { count: passkeyCount })] : []),
  ];
  const hasFactor = methods.length > 0;

  return (
    <>
      <TabPanel title={t('users.mfaTitle')} bodyClassName="space-y-4">
        <p className="text-sm text-muted-foreground">
          {hasFactor
            ? t('users.mfaOnDescription', { method: methods.join(', '), context: subject })
            : t('users.mfaOffDescription', { context: subject })}
        </p>
        {hasFactor && canWrite && (
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            onClick={() => {
              setOpen(true);
            }}
          >
            <ShieldOff className="h-4 w-4" />
            {t('users.mfaReset')}
          </Button>
        )}
      </TabPanel>
      {open && (
        <AccountProofDialog
          path={resetPath}
          idPrefix={`${subject}-mfa-reset-proof`}
          title={t('users.mfaReset')}
          description={t('users.mfaResetConfirm', { context: subject })}
          proofHint={t('users.mfaResetProofHint', { context: subject })}
          success={t('users.mfaResetSuccess')}
          queryKey={queryKey}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
