// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ErrorState } from '@/components/ui/content-state';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTab } from '@/hooks/use-tab';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { ProfilePersonalInfo } from '@/components/profile/ProfilePersonalInfo';
import { ProfileAppearance } from '@/components/profile/ProfileAppearance';
import { ProfilePassword } from '@/components/profile/ProfilePassword';
import { ProfileMfa } from '@/components/profile/ProfileMfa';
import { ProfilePasskeys } from '@/components/profile/ProfilePasskeys';
import { SsoLinkCard } from '@/components/user/SsoLinkCard';
import { ProfileNotifications } from '@/components/profile/ProfileNotifications';
import { ProfileChatbotAi } from '@/components/profile/ProfileChatbotAi';
import { ProfileSupportAi } from '@/components/profile/ProfileSupportAi';
import { api } from '@/lib/api';
import { useIsFleetUser } from '@/lib/auth';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { LoadingLogo } from '@/components/loading-logo';
import type { AvatarData } from '@/components/AccountAvatar';

export interface UserMe {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  roleId: string;
  isActive: boolean;
  language: string;
  timezone: string;
  lastLoginAt: string | null;
  createdAt: string;
  role: { id: string; name: string } | null;
  ssoLinkAllowed?: boolean;
  ssoLinked?: boolean;
  avatar?: AvatarData | null;
}

export function Profile(): React.JSX.Element {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useTab('personal');

  const {
    data: user,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['users', 'me'],
    queryFn: () => api.get<UserMe>('/v1/users/me'),
  });

  // Public flags: every user opens their profile, most without settings permissions.
  const {
    flags: { chatbotAiEnabled },
  } = useFeatureFlags();
  const { data: securityPublic } = useQuery({
    queryKey: ['security-public'],
    queryFn: () =>
      api.get<{ supportAiEnabled: boolean; ssoEnabled?: boolean }>('/v1/security/public'),
  });
  // A fleet user has no assistant or support: no personal AI settings for it.
  const isFleetUser = useIsFleetUser();
  const showChatbotAi = chatbotAiEnabled && !isFleetUser;
  const showSupportAi = securityPublic?.supportAiEnabled === true && !isFleetUser;
  const ssoEnabled = securityPublic?.ssoEnabled === true;
  const queryClient = useQueryClient();

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (user == null) {
    return (
      <div className="space-y-6">
        <ListPageHeader title={t('profile.title')} />
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <ListPageHeader title={t('profile.title')} />

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="personal">{t('profile.personalInfo')}</TabsTrigger>
          <TabsTrigger value="appearance">{t('profile.appearance')}</TabsTrigger>
          <TabsTrigger value="password">{t('profile.changePassword')}</TabsTrigger>
          <TabsTrigger value="mfa">{t('profile.mfaSecurity')}</TabsTrigger>
          <TabsTrigger value="notifications">{t('profile.notifications')}</TabsTrigger>
          {showChatbotAi && <TabsTrigger value="chatbotAi">{t('profile.chatbotAi')}</TabsTrigger>}
          {showSupportAi && <TabsTrigger value="supportAi">{t('profile.supportAi')}</TabsTrigger>}
        </TabsList>
        <TabsContent value="personal">
          <ProfilePersonalInfo user={user} />
        </TabsContent>
        <TabsContent value="appearance">
          <ProfileAppearance />
        </TabsContent>
        <TabsContent value="password">
          <ProfilePassword />
        </TabsContent>
        <TabsContent value="mfa">
          <div className="space-y-6">
            <ProfileMfa />
            <ProfilePasskeys />
            {ssoEnabled && (
              <SsoLinkCard
                linked={user.ssoLinked === true}
                allowed={user.ssoLinkAllowed === true}
                allow={(proof) => api.post('/v1/users/me/sso-link', proof != null ? { proof } : {})}
                onChanged={() => {
                  void queryClient.invalidateQueries({ queryKey: ['users', 'me'] });
                }}
              />
            )}
          </div>
        </TabsContent>
        <TabsContent value="notifications">
          <ProfileNotifications />
        </TabsContent>
        {showChatbotAi && (
          <TabsContent value="chatbotAi">
            <ProfileChatbotAi />
          </TabsContent>
        )}
        {showSupportAi && (
          <TabsContent value="supportAi">
            <ProfileSupportAi />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
