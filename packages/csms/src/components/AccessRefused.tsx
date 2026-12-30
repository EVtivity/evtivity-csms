// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface AccessRefusedProps {
  /**
   * `permission`: the viewer's role lacks the page's read permission.
   * `allSites`: a company-wide page and the viewer reaches only some sites.
   */
  reason: 'permission' | 'allSites';
}

/** The one access refused state, shown in place of a page the viewer cannot open. */
export function AccessRefused({ reason }: AccessRefusedProps): React.JSX.Element {
  const navigate = useNavigate();
  // In place of the Dashboard itself the button would lead back here.
  const onHome = useLocation().pathname === '/';
  const { t } = useTranslation();

  return (
    <div
      className="flex flex-col items-center justify-center gap-4 py-24 text-center"
      data-testid="access-refused"
    >
      <Lock className="h-12 w-12 text-muted-foreground" />
      <h1 className="text-2xl md:text-3xl font-bold">
        {reason === 'allSites' ? t('common.allSiteAccessRequired') : t('common.noAccess')}
      </h1>
      <p className="text-sm text-muted-foreground">
        {reason === 'allSites'
          ? t('common.allSiteAccessRequiredDescription')
          : t('common.noAccessDescription')}
      </p>
      {!onHome && (
        <Button
          onClick={() => {
            void navigate('/');
          }}
        >
          {t('common.backToHome')}
        </Button>
      )}
    </div>
  );
}
