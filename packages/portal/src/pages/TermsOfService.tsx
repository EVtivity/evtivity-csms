// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import { toUiLanguage } from '@evtivity/lib/languages';
import { api } from '@/lib/api';
import { AuthBranding, AuthFooter, useAuthBranding } from '@/components/AuthBranding';
import { safeLegalHtml } from '@/lib/legal-html';

export function TermsOfService(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const lang = toUiLanguage(i18n.language);
  const { companyName, companyLogo, branding } = useAuthBranding();
  const { data, isLoading } = useQuery({
    queryKey: ['content', 'terms-of-service', lang],
    queryFn: () => api.get<{ html: string }>(`/v1/portal/content/terms-of-service?lang=${lang}`),
  });
  const safeHtml = data != null ? safeLegalHtml(data.html) : '';
  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-3xl mx-auto px-6 py-12">
        <AuthBranding companyName={companyName} companyLogo={companyLogo} linkTo="/login" />
        <Link
          to="/login"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-8"
        >
          <ChevronLeft className="h-4 w-4" />
          {t('common.back')}
        </Link>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : (
          // Content is sanitized with the legal HTML policy before rendering
          <div
            className="prose prose-sm dark:prose-invert max-w-none"
            dangerouslySetInnerHTML={{ __html: safeHtml }}
          />
        )}
      </div>
      <AuthFooter companyName={companyName} branding={branding} />
    </div>
  );
}
