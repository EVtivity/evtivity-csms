// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EventSettingsLayout } from '@/components/EventSettingsLayout';
import {
  OPERATOR_ACCOUNT_EVENTS,
  OPERATOR_SUPPORT_EVENTS,
  OPERATOR_SESSION_EVENTS,
  OPERATOR_PAYMENT_EVENTS,
  OPERATOR_PAYMENT_TERMINAL_EVENTS,
  OPERATOR_LOAD_MANAGEMENT_EVENTS,
  OPERATOR_LOCAL_CONTROLLER_EVENTS,
  SITE_HOST_EVENTS,
  FLEET_BILLING_SYSTEM_EVENTS,
  FLEET_MANAGER_EVENTS,
  FLEET_INVITATION_EVENTS,
  FLEET_DEPARTURE_EVENTS,
  FLEET_INVOICE_EVENTS,
  OPERATOR_AI_EVENTS,
  SECURITY_NOTICE_EVENTS,
} from '@/lib/template-variables';

const CHANNELS = ['email', 'sms'] as const;

export function SystemEvents(): React.JSX.Element {
  const { t } = useTranslation();

  return (
    <EventSettingsLayout
      sidebarTitle={t('notifications.systemEventTypes')}
      emptyMessage={t('notifications.selectSystemEvent')}
      sections={[
        { title: t('notifications.operatorEvents'), events: OPERATOR_ACCOUNT_EVENTS },
        { title: t('notifications.supportEvents'), events: OPERATOR_SUPPORT_EVENTS },
        { title: t('notifications.sessionAlertEvents'), events: OPERATOR_SESSION_EVENTS },
        { title: t('notifications.paymentAlertEvents'), events: OPERATOR_PAYMENT_EVENTS },
        {
          title: t('notifications.paymentTerminalAlertEvents'),
          events: OPERATOR_PAYMENT_TERMINAL_EVENTS,
        },
        {
          title: t('notifications.loadManagementAlertEvents'),
          events: OPERATOR_LOAD_MANAGEMENT_EVENTS,
        },
        {
          title: t('notifications.localControllerAlertEvents'),
          events: OPERATOR_LOCAL_CONTROLLER_EVENTS,
        },
        { title: t('notifications.siteHostEvents'), events: SITE_HOST_EVENTS },
        { title: t('notifications.fleetBillingAlertEvents'), events: FLEET_BILLING_SYSTEM_EVENTS },
        { title: t('notifications.fleetManagerEvents'), events: FLEET_MANAGER_EVENTS },
        { title: t('notifications.fleetInvitationEvents'), events: FLEET_INVITATION_EVENTS },
        { title: t('notifications.fleetDepartureAlertEvents'), events: FLEET_DEPARTURE_EVENTS },
        { title: t('notifications.fleetInvoiceEvents'), events: FLEET_INVOICE_EVENTS },
        { title: t('notifications.aiEvents'), events: OPERATOR_AI_EVENTS },
        { title: t('notifications.securityEvents'), events: SECURITY_NOTICE_EVENTS },
      ]}
      channels={CHANNELS}
      channelTooltip={t('notifications.channelTooltipSystem')}
    />
  );
}
