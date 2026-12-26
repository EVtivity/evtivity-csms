// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AuthBranding, AuthFooter, useAuthBranding } from '@/components/AuthBranding';
import { Card, CardContent } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/content-state';
import { ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';

/**
 * A public charger or location page that never loaded: "not found" only for a 404,
 * else what went wrong (a busy limit included) with Retry. A page that has data keeps
 * it when a later refresh fails.
 */
export function PublicLoadError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { companyName, companyLogo, branding } = useAuthBranding();
  const missing = error == null || (error instanceof ApiError && error.status === 404);
  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <AuthBranding companyName={companyName} companyLogo={companyLogo} />
      <Card className="w-full max-w-sm">
        <CardContent className="p-6">
          {missing ? (
            <ErrorState className="py-0" message={t('charger.notFound')} />
          ) : (
            <ErrorState
              className="py-0"
              message={getErrorMessage(error, t, 'common.loadError')}
              onRetry={onRetry}
            />
          )}
        </CardContent>
      </Card>
      <AuthFooter companyName={companyName} branding={branding} />
    </div>
  );
}
