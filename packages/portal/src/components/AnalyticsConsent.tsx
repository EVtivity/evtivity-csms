// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { CARD_CLASS } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { useAnalyticsId } from '@/hooks/use-gtag';
import { setAnalyticsChoice, useAnalyticsChoice } from '@/lib/analytics-consent';

/**
 * Asks once whether Google Analytics may run, only while the operator stored an ID. Both
 * answers look the same and take one click, and the page stays usable without one.
 */
export function AnalyticsConsent(): React.JSX.Element | null {
  const { t } = useTranslation();
  const id = useAnalyticsId();
  const choice = useAnalyticsChoice();
  if (id == null || choice != null) return null;
  return (
    <section
      aria-labelledby="analytics-consent-title"
      data-testid="analytics-consent"
      className={cn(
        CARD_CLASS,
        'fixed inset-x-4 bottom-20 z-50 mx-auto max-w-md space-y-3 p-4 shadow-lg',
      )}
    >
      <h2 id="analytics-consent-title" className="text-sm font-semibold">
        {t('analytics.title')}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t('analytics.question')}{' '}
        <Link to="/privacy-policy" className="text-link hover:underline">
          {t('authFooter.privacyPolicy')}
        </Link>
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setAnalyticsChoice('declined');
          }}
        >
          {t('analytics.decline')}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setAnalyticsChoice('accepted');
          }}
        >
          {t('analytics.accept')}
        </Button>
      </div>
    </section>
  );
}

/** Asks the question again, for a visitor who changes their mind. */
export function AnalyticsChoiceLink(): React.JSX.Element | null {
  const { t } = useTranslation();
  const id = useAnalyticsId();
  const choice = useAnalyticsChoice();
  if (id == null || choice == null) return null;
  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      onClick={() => {
        setAnalyticsChoice(null);
      }}
    >
      {t('analytics.change')}
    </Button>
  );
}
