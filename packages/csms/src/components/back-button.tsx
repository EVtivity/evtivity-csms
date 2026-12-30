// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface BackButtonProps {
  /**
   * Per-page default destination used when the page was opened by its address
   * (direct link, fresh tab), so no page of the dashboard comes before it. Most
   * callers want this and nothing else; e.g., a detail page passes its listing route.
   */
  to?: string;
  /**
   * Hard override. When set, the button always goes here regardless of browser
   * history. Use this only when the natural Back target is wrong - e.g., a
   * Progress page that you reach by clicking "Start" on Details should send you
   * to the History tab on Back, not back to Details.
   */
  forceTo?: string;
}

/**
 * A page of the dashboard comes before this one. The router counts its entries in the state of the
 * browser history, also across a reload; `history.length` counts other websites too.
 */
function hasPageBefore(): boolean {
  const state = window.history.state as { idx?: unknown } | null;
  return typeof state?.idx === 'number' && state.idx > 0;
}

export function BackButton({ to, forceTo }: BackButtonProps): React.JSX.Element {
  const navigate = useNavigate();
  const { t } = useTranslation();

  return (
    <Button
      type="button"
      variant="outline"
      size="icon-header"
      aria-label={t('nav.back')}
      onClick={() => {
        // Priority: explicit override -> page before -> page default -> root.
        if (forceTo != null) {
          void navigate(forceTo);
        } else if (hasPageBefore()) {
          void navigate(-1);
        } else {
          // Takes the place of this page. Otherwise Back on the next page would return here.
          void navigate(to ?? '/', { replace: true });
        }
      }}
    >
      <ArrowLeft className="h-4 w-4" />
    </Button>
  );
}
