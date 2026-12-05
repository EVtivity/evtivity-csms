// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { CollapsibleCard } from '@/components/ui/collapsible-card';
import type { EditorSection } from './editor-sections';

/**
 * One section of the template editor: a shared CollapsibleCard whose header
 * opens and closes it. The header marks the problems and warnings the section holds for
 * the picked invoice language, so a closed section hides none of them. The
 * header stays outside the disabled fieldset, so a reader can open it too.
 */
export function EditorSectionCard({
  id,
  title,
  description,
  open,
  onOpenChange,
  problems = 0,
  warnings = 0,
  disabled = false,
  children,
}: {
  id: EditorSection;
  title: string;
  description?: React.ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  problems?: number;
  warnings?: number;
  /** Read-only: the fields are disabled, the header still opens and closes. */
  disabled?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const marker =
    problems > 0 || warnings > 0 ? (
      <span className="inline-flex flex-wrap gap-1" data-testid={`template-section-${id}-marker`}>
        {problems > 0 && (
          <Badge variant="destructive">
            {t('invoiceTemplates.languagePicker.problems', { count: problems })}
          </Badge>
        )}
        {warnings > 0 && (
          <Badge variant="warning">
            {t('invoiceTemplates.languagePicker.warnings', { count: warnings })}
          </Badge>
        )}
      </span>
    ) : undefined;
  return (
    <CollapsibleCard
      data-testid={`template-section-${id}`}
      title={title}
      description={description}
      summary={marker}
      open={open}
      onOpenChange={onOpenChange}
    >
      <fieldset disabled={disabled} className="min-w-0 space-y-6">
        {children}
      </fieldset>
    </CollapsibleCard>
  );
}
