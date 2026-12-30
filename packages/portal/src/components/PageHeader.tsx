// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useBackOrTo } from '@/hooks/use-back-to-parent';

/** Where Back leads. Every page names one, so none leads out of the app or nowhere. */
export type PageBack =
  /** Always this page. */
  | { backTo: string; fallbackTo?: never; onBack?: never }
  /** The page before, or this one when the page is the first of the visit (a link, its address). */
  | { fallbackTo: string; backTo?: never; onBack?: never }
  /** For a page whose Back depends on how it was opened. */
  | { onBack: () => void; backTo?: never; fallbackTo?: never };

export type PageHeaderProps = PageBack & {
  title: React.ReactNode;
  /** Under the title: the copyable id, a case number or a short line of text. */
  subtitle?: React.ReactNode;
  children?: React.ReactNode;
};

export function PageHeader({
  title,
  subtitle,
  backTo,
  fallbackTo,
  onBack,
  children,
}: PageHeaderProps): React.JSX.Element {
  const navigate = useNavigate();
  const backOrFallback = useBackOrTo(fallbackTo ?? '/');
  const { t } = useTranslation();

  return (
    <div className="flex items-center justify-between gap-2" data-testid="page-header">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0"
          onClick={() => {
            if (onBack != null) onBack();
            else if (backTo != null) void navigate(backTo);
            else backOrFallback();
          }}
          aria-label={t('common.back')}
        >
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0">
          <h1 className="text-xl font-bold wrap-anywhere">{title}</h1>
          {subtitle}
        </div>
      </div>
      {children != null && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}
