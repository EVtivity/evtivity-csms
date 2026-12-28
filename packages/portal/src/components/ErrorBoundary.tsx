// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import i18next from 'i18next';
import { Button } from '@/components/ui/button';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

/**
 * The code of a page is fetched when it is opened: without a connection, or from an open tab after
 * an update of the system, the browser cannot get it (Chromium and Edge, Firefox, Safari).
 */
const PAGE_NOT_LOADED =
  /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ErrorBoundary caught:', error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      // Works without the texts too: the error can come before they are loaded.
      const t = (key: string, english: string): string =>
        i18next.isInitialized ? i18next.t(key, { defaultValue: english }) : english;
      const notLoaded = PAGE_NOT_LOADED.test(this.state.error?.message ?? '');
      return (
        <div className="flex min-h-screen items-center justify-center p-4" data-testid="error-page">
          <div className="max-w-md space-y-4 text-center">
            <h1 className="text-xl font-bold text-destructive">
              {notLoaded
                ? t('errorPage.loadTitle', 'This page could not be loaded')
                : t('errorPage.title', 'Something went wrong')}
            </h1>
            <p className="text-sm text-muted-foreground">
              {notLoaded
                ? t('errorPage.loadText', 'Check your connection and load the page again.')
                : t('errorPage.text', 'This page could not be shown.')}
            </p>
            {!notLoaded && (
              <p className="font-mono text-xs break-words text-muted-foreground">
                {this.state.error?.message}
              </p>
            )}
            {notLoaded ? (
              <Button
                type="button"
                onClick={() => {
                  window.location.reload();
                }}
              >
                {t('errorPage.loadAgain', 'Load again')}
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, error: null });
                  window.location.href = '/';
                }}
              >
                {t('common.backToHome', 'Return home')}
              </Button>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
