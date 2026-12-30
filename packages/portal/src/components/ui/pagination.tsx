// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface PaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

/** Prev and Next with "Page N of M", the same control as the CSMS. Nothing for one page. */
export function Pagination({
  page,
  totalPages,
  onPageChange,
}: PaginationProps): React.JSX.Element | null {
  const { t } = useTranslation();

  if (totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-center gap-4">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={page === 1}
        onClick={() => {
          onPageChange(page - 1);
        }}
      >
        <ChevronLeft className="h-4 w-4" />
        {t('common.prev')}
      </Button>
      <span className="text-sm text-muted-foreground">
        {t('common.pageOf', { page, totalPages })}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={page === totalPages}
        onClick={() => {
          onPageChange(page + 1);
        }}
      >
        {t('common.next')}
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  );
}
