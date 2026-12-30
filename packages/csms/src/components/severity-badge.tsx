// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge, type BadgeProps } from '@/components/ui/badge';

const STYLE: Record<string, Pick<BadgeProps, 'variant' | 'className'>> = {
  critical: { variant: 'destructive', className: 'text-destructive-foreground' },
  // Red is for critical alone; no badge variant is orange.
  high: { variant: 'outline', className: 'border-transparent bg-orange-500 text-orange-950' },
  medium: { variant: 'warning' },
  low: { variant: 'secondary' },
  info: { variant: 'outline' },
};

/** The severity of a security event, each in its own color. */
export function SeverityBadge({ severity }: { severity: string }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Badge {...(STYLE[severity] ?? { variant: 'outline' })}>
      {t(`severity.${severity}`, { defaultValue: severity })}
    </Badge>
  );
}
