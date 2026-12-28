// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { toUiLanguage } from '@evtivity/lib/languages';
import { Button } from '@/components/ui/button';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { useAuth } from '@/lib/auth';
import { useDriverLegal } from '@/lib/legal';
import { LegalAcceptanceStep } from './LegalAcceptanceStep';

/**
 * Shows the signed-in portal only once the driver owes no legal document:
 * every sign-in path (password, MFA, passkey, activation, invitation) reaches
 * the portal through here. A failed read keeps the portal closed, as the API does.
 */
export function LegalAcceptanceGate({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const logout = useAuth((s) => s.logout);
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useDriverLegal(toUiLanguage(i18n.language));

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoadingState />
      </div>
    );
  }
  if (isError || data == null) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-4">
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
        <Button
          variant="outline"
          onClick={() => {
            void logout().then(() => navigate('/login'));
          }}
        >
          {t('profile.signOut')}
        </Button>
      </div>
    );
  }
  if (data.owed.length > 0) return <LegalAcceptanceStep legal={data} />;
  return <>{children}</>;
}
