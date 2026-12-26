// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { CardHeader } from '@/components/ui/card';

export interface AuthCardHeaderProps {
  title: React.ReactNode;
  /** One line under the title; left out when null. */
  subtitle?: React.ReactNode;
  /** Status lines under the title and subtitle (an error, a sent notice, a live status). */
  children?: React.ReactNode;
}

/** The centered header of a sign-in page card: the page title, a subtitle and status lines. */
export function AuthCardHeader({
  title,
  subtitle,
  children,
}: AuthCardHeaderProps): React.JSX.Element {
  return (
    <CardHeader className="text-center">
      <h2 className="text-2xl font-semibold">{title}</h2>
      {subtitle != null && subtitle !== false && (
        <p className="text-sm text-muted-foreground wrap-anywhere">{subtitle}</p>
      )}
      {children}
    </CardHeader>
  );
}
