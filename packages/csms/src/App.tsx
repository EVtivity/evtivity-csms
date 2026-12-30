// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { lazy, Suspense, useEffect } from 'react';
import { createBrowserRouter, RouterProvider, Routes, Route } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { UnsavedChangesQuestion } from '@/components/UnsavedChangesQuestion';
import { queryClient } from '@/lib/query';
import { useAuth } from '@/lib/auth';
import { useGtag } from '@/hooks/use-gtag';
import { RecordPage } from '@/components/RecordPage';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ToastProvider } from '@/components/ui/toast';
import { MutationErrorToasts } from '@/components/MutationErrorToasts';
import { Layout } from '@/components/Layout';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { AdminRoute } from '@/components/AdminRoute';
import { AllSiteRoute } from '@/components/AllSiteRoute';
import { FeatureGate } from '@/components/FeatureGate';
import { Login } from '@/pages/Login';
import { ForgotPassword } from '@/pages/ForgotPassword';
import { ResetPassword } from '@/pages/ResetPassword';
import { SetPassword } from '@/pages/SetPassword';
import { MfaSetup } from '@/pages/MfaSetup';

const Dashboard = lazy(() => import('@/pages/Dashboard').then((m) => ({ default: m.Dashboard })));
const Sites = lazy(() => import('@/pages/Sites').then((m) => ({ default: m.Sites })));
const SiteCreate = lazy(() =>
  import('@/pages/SiteCreate').then((m) => ({ default: m.SiteCreate })),
);
const SiteDetail = lazy(() =>
  import('@/pages/SiteDetail').then((m) => ({ default: m.SiteDetail })),
);
const Stations = lazy(() => import('@/pages/Stations').then((m) => ({ default: m.Stations })));
const Sims = lazy(() => import('@/pages/Sims').then((m) => ({ default: m.Sims })));
const LocalControllers = lazy(() =>
  import('@/pages/LocalControllers').then((m) => ({ default: m.LocalControllers })),
);
const LocalControllerNew = lazy(() =>
  import('@/pages/LocalControllerNew').then((m) => ({ default: m.LocalControllerNew })),
);
const LocalControllerDetail = lazy(() =>
  import('@/pages/LocalControllerDetail').then((m) => ({ default: m.LocalControllerDetail })),
);
const PaymentTerminals = lazy(() =>
  import('@/pages/PaymentTerminals').then((m) => ({ default: m.PaymentTerminals })),
);
const PaymentTerminalNew = lazy(() =>
  import('@/pages/PaymentTerminalNew').then((m) => ({ default: m.PaymentTerminalNew })),
);
const PaymentTerminalDetail = lazy(() =>
  import('@/pages/PaymentTerminalDetail').then((m) => ({ default: m.PaymentTerminalDetail })),
);
const SimDetail = lazy(() => import('@/pages/SimDetail').then((m) => ({ default: m.SimDetail })));
const StationCreate = lazy(() =>
  import('@/pages/StationCreate').then((m) => ({ default: m.StationCreate })),
);
const StationDetail = lazy(() =>
  import('@/pages/StationDetail').then((m) => ({ default: m.StationDetail })),
);
const Sessions = lazy(() => import('@/pages/Sessions').then((m) => ({ default: m.Sessions })));
const Drivers = lazy(() => import('@/pages/Drivers').then((m) => ({ default: m.Drivers })));
const DriverCreate = lazy(() =>
  import('@/pages/DriverCreate').then((m) => ({ default: m.DriverCreate })),
);
const DriverDetail = lazy(() =>
  import('@/pages/DriverDetail').then((m) => ({ default: m.DriverDetail })),
);
const PaymentReturn = lazy(() =>
  import('@/pages/PaymentReturn').then((m) => ({ default: m.PaymentReturn })),
);
const Pricing = lazy(() => import('@/pages/Pricing').then((m) => ({ default: m.Pricing })));
const PricingGroupCreate = lazy(() =>
  import('@/pages/PricingGroupCreate').then((m) => ({ default: m.PricingGroupCreate })),
);
const PricingGroupDetail = lazy(() =>
  import('@/pages/PricingGroupDetail').then((m) => ({ default: m.PricingGroupDetail })),
);
const TariffCreate = lazy(() =>
  import('@/pages/TariffCreate').then((m) => ({ default: m.TariffCreate })),
);
const TariffDetail = lazy(() =>
  import('@/pages/TariffDetail').then((m) => ({ default: m.TariffDetail })),
);
const PricingHolidays = lazy(() =>
  import('@/pages/PricingHolidays').then((m) => ({ default: m.PricingHolidays })),
);
const UsersPage = lazy(() => import('@/pages/Users').then((m) => ({ default: m.UsersPage })));
const UserCreate = lazy(() =>
  import('@/pages/UserCreate').then((m) => ({ default: m.UserCreate })),
);
const UserDetail = lazy(() =>
  import('@/pages/UserDetail').then((m) => ({ default: m.UserDetail })),
);
const SessionDetail = lazy(() =>
  import('@/pages/SessionDetail').then((m) => ({ default: m.SessionDetail })),
);
const Invoices = lazy(() => import('@/pages/Invoices').then((m) => ({ default: m.Invoices })));
const Payments = lazy(() => import('@/pages/Payments').then((m) => ({ default: m.Payments })));
const ReceivedPaymentNew = lazy(() =>
  import('@/pages/ReceivedPaymentNew').then((m) => ({ default: m.ReceivedPaymentNew })),
);
const ReceivedPaymentDetail = lazy(() =>
  import('@/pages/ReceivedPaymentDetail').then((m) => ({ default: m.ReceivedPaymentDetail })),
);
const InvoiceDetail = lazy(() =>
  import('@/pages/InvoiceDetail').then((m) => ({ default: m.InvoiceDetail })),
);
const Fleets = lazy(() => import('@/pages/Fleets').then((m) => ({ default: m.Fleets })));
const FleetCreate = lazy(() =>
  import('@/pages/FleetCreate').then((m) => ({ default: m.FleetCreate })),
);
const FleetDetail = lazy(() =>
  import('@/pages/FleetDetail').then((m) => ({ default: m.FleetDetail })),
);
const FleetAddDriver = lazy(() =>
  import('@/pages/FleetAddDriver').then((m) => ({ default: m.FleetAddDriver })),
);
const FleetAddStation = lazy(() =>
  import('@/pages/FleetAddStation').then((m) => ({ default: m.FleetAddStation })),
);
const FleetAssignPricing = lazy(() =>
  import('@/pages/FleetAssignPricing').then((m) => ({ default: m.FleetAssignPricing })),
);
const MaintenanceEventStations = lazy(() =>
  import('@/pages/MaintenanceEventStations').then((m) => ({ default: m.MaintenanceEventStations })),
);
const SiteAssignPricing = lazy(() =>
  import('@/pages/SiteAssignPricing').then((m) => ({ default: m.SiteAssignPricing })),
);
const StationAssignPricing = lazy(() =>
  import('@/pages/StationAssignPricing').then((m) => ({ default: m.StationAssignPricing })),
);
const DriverAssignPricing = lazy(() =>
  import('@/pages/DriverAssignPricing').then((m) => ({ default: m.DriverAssignPricing })),
);
const DriverTokenCreate = lazy(() =>
  import('@/pages/DriverTokenCreate').then((m) => ({ default: m.DriverTokenCreate })),
);
const VehicleCreate = lazy(() =>
  import('@/pages/VehicleCreate').then((m) => ({ default: m.VehicleCreate })),
);
const VehicleDetail = lazy(() =>
  import('@/pages/VehicleDetail').then((m) => ({ default: m.VehicleDetail })),
);
const FleetAddVehicle = lazy(() =>
  import('@/pages/FleetAddVehicle').then((m) => ({ default: m.FleetAddVehicle })),
);
const Tokens = lazy(() => import('@/pages/Tokens').then((m) => ({ default: m.Tokens })));
const TokenCreate = lazy(() =>
  import('@/pages/TokenCreate').then((m) => ({ default: m.TokenCreate })),
);
const TokenDetail = lazy(() =>
  import('@/pages/TokenDetail').then((m) => ({ default: m.TokenDetail })),
);
const AuthorizeLog = lazy(() =>
  import('@/pages/AuthorizeLog').then((m) => ({ default: m.AuthorizeLog })),
);
const AiInsights = lazy(() =>
  import('@/pages/AiInsights').then((m) => ({ default: m.AiInsights })),
);
const AiInsightDetail = lazy(() =>
  import('@/pages/AiInsightDetail').then((m) => ({ default: m.AiInsightDetail })),
);
const Settings = lazy(() => import('@/pages/Settings').then((m) => ({ default: m.Settings })));
const InvoiceTemplates = lazy(() =>
  import('@/pages/InvoiceTemplates').then((m) => ({ default: m.InvoiceTemplates })),
);
const InvoiceTemplateNew = lazy(() =>
  import('@/pages/InvoiceTemplateNew').then((m) => ({ default: m.InvoiceTemplateNew })),
);
const LegalDocumentDetail = lazy(() =>
  import('@/pages/LegalDocumentDetail').then((m) => ({ default: m.LegalDocumentDetail })),
);
const LegalDocumentVersion = lazy(() =>
  import('@/pages/LegalDocumentVersion').then((m) => ({ default: m.LegalDocumentVersion })),
);
const InvoiceTemplateDetail = lazy(() =>
  import('@/pages/InvoiceTemplateDetail').then((m) => ({ default: m.InvoiceTemplateDetail })),
);
const NotificationRules = lazy(() =>
  import('@/pages/NotificationRules').then((m) => ({ default: m.NotificationRules })),
);
const Reservations = lazy(() =>
  import('@/pages/Reservations').then((m) => ({ default: m.Reservations })),
);
const ReservationCreate = lazy(() =>
  import('@/pages/ReservationCreate').then((m) => ({ default: m.ReservationCreate })),
);
const ReservationDetail = lazy(() =>
  import('@/pages/ReservationDetail').then((m) => ({ default: m.ReservationDetail })),
);
const AccessLogs = lazy(() =>
  import('@/pages/AccessLogs').then((m) => ({ default: m.AccessLogs })),
);
const Reports = lazy(() => import('@/pages/Reports').then((m) => ({ default: m.Reports })));
const Profile = lazy(() => import('@/pages/Profile').then((m) => ({ default: m.Profile })));
const SupportCases = lazy(() =>
  import('@/pages/SupportCases').then((m) => ({ default: m.SupportCases })),
);
const SupportCaseCreate = lazy(() =>
  import('@/pages/SupportCaseCreate').then((m) => ({ default: m.SupportCaseCreate })),
);
const SupportCaseDetail = lazy(() =>
  import('@/pages/SupportCaseDetail').then((m) => ({ default: m.SupportCaseDetail })),
);
const RoamingLayout = lazy(() =>
  import('@/pages/RoamingLayout').then((m) => ({ default: m.RoamingLayout })),
);
const RoamingPartners = lazy(() =>
  import('@/pages/RoamingPartners').then((m) => ({ default: m.RoamingPartners })),
);
const RoamingPartnerCreate = lazy(() =>
  import('@/pages/RoamingPartnerCreate').then((m) => ({ default: m.RoamingPartnerCreate })),
);
const RoamingPartnerDetail = lazy(() =>
  import('@/pages/RoamingPartnerDetail').then((m) => ({ default: m.RoamingPartnerDetail })),
);
const RoamingLocations = lazy(() =>
  import('@/pages/RoamingLocations').then((m) => ({ default: m.RoamingLocations })),
);
const RoamingSessions = lazy(() =>
  import('@/pages/RoamingSessions').then((m) => ({ default: m.RoamingSessions })),
);
const RoamingCdrs = lazy(() =>
  import('@/pages/RoamingCdrs').then((m) => ({ default: m.RoamingCdrs })),
);
const RoamingTariffs = lazy(() =>
  import('@/pages/RoamingTariffs').then((m) => ({ default: m.RoamingTariffs })),
);
const RoamingHistory = lazy(() =>
  import('@/pages/RoamingHistory').then((m) => ({ default: m.RoamingHistory })),
);
const RoamingTariffMappingCreate = lazy(() =>
  import('@/pages/RoamingTariffMappingCreate').then((m) => ({
    default: m.RoamingTariffMappingCreate,
  })),
);
const RoamingTariffMappingDetail = lazy(() =>
  import('@/pages/RoamingTariffMappingDetail').then((m) => ({
    default: m.RoamingTariffMappingDetail,
  })),
);
const CertificateBatchCreate = lazy(() =>
  import('@/pages/CertificateBatchCreate').then((m) => ({ default: m.CertificateBatchCreate })),
);
const CertificateBatchDetail = lazy(() =>
  import('@/pages/CertificateBatchDetail').then((m) => ({ default: m.CertificateBatchDetail })),
);
const FirmwareCampaignCreate = lazy(() =>
  import('@/pages/FirmwareCampaignCreate').then((m) => ({
    default: m.FirmwareCampaignCreate,
  })),
);
const FirmwareCampaignDetail = lazy(() =>
  import('@/pages/FirmwareCampaignDetail').then((m) => ({
    default: m.FirmwareCampaignDetail,
  })),
);
const FirmwareCampaignProgressDetail = lazy(() =>
  import('@/pages/FirmwareCampaignProgressDetail').then((m) => ({
    default: m.FirmwareCampaignProgressDetail,
  })),
);
const SmartChargingTemplates = lazy(() =>
  import('@/pages/SmartChargingTemplates').then((m) => ({
    default: m.SmartChargingTemplates,
  })),
);
const SmartChargingTemplateCreate = lazy(() =>
  import('@/pages/SmartChargingTemplateCreate').then((m) => ({
    default: m.SmartChargingTemplateCreate,
  })),
);
const SmartChargingTemplateDetail = lazy(() =>
  import('@/pages/SmartChargingTemplateDetail').then((m) => ({
    default: m.SmartChargingTemplateDetail,
  })),
);
const SmartChargingPushDetail = lazy(() =>
  import('@/pages/SmartChargingPushDetail').then((m) => ({
    default: m.SmartChargingPushDetail,
  })),
);
const ConfigTemplateCreate = lazy(() =>
  import('@/pages/ConfigTemplateCreate').then((m) => ({ default: m.ConfigTemplateCreate })),
);
const ConfigTemplateDetail = lazy(() =>
  import('@/pages/ConfigTemplateDetail').then((m) => ({ default: m.ConfigTemplateDetail })),
);
const ConfigTemplatePushDetail = lazy(() =>
  import('@/pages/ConfigTemplatePushDetail').then((m) => ({
    default: m.ConfigTemplatePushDetail,
  })),
);
const ConformanceDetail = lazy(() =>
  import('@/pages/ConformanceDetail').then((m) => ({ default: m.ConformanceDetail })),
);
const Certificates = lazy(() =>
  import('@/pages/Certificates').then((m) => ({ default: m.Certificates })),
);
const Audit = lazy(() => import('@/pages/Audit').then((m) => ({ default: m.Audit })));
const PrivacyPolicy = lazy(() =>
  import('@/pages/PrivacyPolicy').then((m) => ({ default: m.PrivacyPolicy })),
);
const TermsOfService = lazy(() =>
  import('@/pages/TermsOfService').then((m) => ({ default: m.TermsOfService })),
);
const NotFound = lazy(() => import('@/pages/NotFound').then((m) => ({ default: m.NotFound })));

const SuspenseFallback = (
  <div className="flex items-center justify-center h-32">
    <p className="text-muted-foreground">Loading...</p>
  </div>
);

function GtagLoader(): null {
  useGtag();
  return null;
}

function AppRoutes(): React.JSX.Element {
  return (
    <>
      <GtagLoader />
      <Suspense fallback={SuspenseFallback}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/set-password" element={<SetPassword />} />
          <Route path="/mfa-setup" element={<MfaSetup />} />
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
          <Route path="/terms-of-service" element={<TermsOfService />} />
          <Route
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="sites" element={<Sites />} />
            <Route
              path="sites/new"
              element={
                <AdminRoute requiredPermission="sites:write">
                  <AllSiteRoute>
                    <SiteCreate />
                  </AllSiteRoute>
                </AdminRoute>
              }
            />
            <Route
              path="sites/:id"
              element={
                <RecordPage>
                  <SiteDetail />
                </RecordPage>
              }
            />
            <Route
              path="sites/:id/pricing/add"
              element={
                <RecordPage>
                  <SiteAssignPricing />
                </RecordPage>
              }
            />
            <Route
              path="sites/:siteId/maintenance/:eventId"
              element={
                <RecordPage>
                  <MaintenanceEventStations />
                </RecordPage>
              }
            />
            <Route path="stations" element={<Stations />} />
            <Route path="stations/new" element={<StationCreate />} />
            <Route
              path="stations/:id"
              element={
                <RecordPage>
                  <StationDetail />
                </RecordPage>
              }
            />
            <Route
              path="stations/:id/pricing/add"
              element={
                <RecordPage>
                  <StationAssignPricing />
                </RecordPage>
              }
            />
            <Route
              path="sims"
              element={
                <AdminRoute requiredPermission="sims:read">
                  <Sims />
                </AdminRoute>
              }
            />
            <Route
              path="sims/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="sims:read">
                    <SimDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="local-controllers"
              element={
                <AdminRoute requiredPermission="stations:read">
                  <LocalControllers />
                </AdminRoute>
              }
            />
            <Route
              path="local-controllers/new"
              element={
                <AdminRoute requiredPermission="stations:write">
                  <LocalControllerNew />
                </AdminRoute>
              }
            />
            <Route
              path="local-controllers/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="stations:read">
                    <LocalControllerDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="payment-terminals"
              element={
                <AdminRoute requiredPermission="paymentTerminals:read">
                  <PaymentTerminals />
                </AdminRoute>
              }
            />
            <Route
              path="payment-terminals/new"
              element={
                <AdminRoute requiredPermission="paymentTerminals:write">
                  <PaymentTerminalNew />
                </AdminRoute>
              }
            />
            <Route
              path="payment-terminals/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="paymentTerminals:read">
                    <PaymentTerminalDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route path="sessions" element={<Sessions />} />
            <Route
              path="sessions/:id"
              element={
                <RecordPage>
                  <SessionDetail />
                </RecordPage>
              }
            />
            <Route
              path="invoices"
              element={
                <AdminRoute requiredPermission="invoices:read">
                  <Invoices />
                </AdminRoute>
              }
            />
            <Route
              path="invoices/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="invoices:read">
                    <InvoiceDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="payments"
              element={
                <AdminRoute requiredPermission="payments:read">
                  <Payments />
                </AdminRoute>
              }
            />
            <Route
              path="payments/received/new"
              element={
                <AdminRoute requiredPermission="payments:write">
                  <ReceivedPaymentNew />
                </AdminRoute>
              }
            />
            <Route
              path="payments/received/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="payments:read">
                    <ReceivedPaymentDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route path="reservations" element={<Reservations />} />
            <Route path="reservations/new" element={<ReservationCreate />} />
            <Route
              path="reservations/:id"
              element={
                <RecordPage>
                  <ReservationDetail />
                </RecordPage>
              }
            />
            <Route path="drivers" element={<Drivers />} />
            <Route path="drivers/new" element={<DriverCreate />} />
            <Route
              path="drivers/:id"
              element={
                <RecordPage>
                  <DriverDetail />
                </RecordPage>
              }
            />
            <Route path="payments/return" element={<PaymentReturn />} />
            <Route
              path="drivers/:id/pricing/add"
              element={
                <RecordPage>
                  <DriverAssignPricing />
                </RecordPage>
              }
            />
            <Route
              path="drivers/:id/tokens/new"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="tokens:write">
                    <DriverTokenCreate />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="drivers/:id/vehicles/new"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="drivers:write">
                    <VehicleCreate />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="drivers/:id/vehicles/:vehicleId"
              element={
                <RecordPage>
                  <VehicleDetail />
                </RecordPage>
              }
            />
            <Route path="pricing" element={<Pricing />} />
            <Route path="pricing/new" element={<PricingGroupCreate />} />
            <Route path="pricing/holidays" element={<PricingHolidays />} />
            <Route
              path="pricing/:id"
              element={
                <RecordPage>
                  <PricingGroupDetail />
                </RecordPage>
              }
            />
            <Route
              path="pricing/:id/tariffs/new"
              element={
                <RecordPage>
                  <TariffCreate />
                </RecordPage>
              }
            />
            <Route
              path="pricing/:id/tariffs/:tariffId"
              element={
                <RecordPage>
                  <TariffDetail />
                </RecordPage>
              }
            />
            <Route element={<FeatureGate feature="fleets" />}>
              <Route path="fleets" element={<Fleets />} />
              <Route path="fleets/new" element={<FleetCreate />} />
              <Route
                path="fleets/:id"
                element={
                  <RecordPage>
                    <FleetDetail />
                  </RecordPage>
                }
              />
              <Route
                path="fleets/:id/vehicles/add"
                element={
                  <RecordPage>
                    <FleetAddVehicle />
                  </RecordPage>
                }
              />
              <Route
                path="fleets/:id/drivers/add"
                element={
                  <RecordPage>
                    <FleetAddDriver />
                  </RecordPage>
                }
              />
              <Route
                path="fleets/:id/stations/add"
                element={
                  <RecordPage>
                    <FleetAddStation />
                  </RecordPage>
                }
              />
              <Route
                path="fleets/:id/pricing/add"
                element={
                  <RecordPage>
                    <FleetAssignPricing />
                  </RecordPage>
                }
              />
            </Route>
            <Route
              path="tokens"
              element={
                <AdminRoute requiredPermission="tokens:read">
                  <Tokens />
                </AdminRoute>
              }
            />
            <Route
              path="tokens/new"
              element={
                <AdminRoute requiredPermission="tokens:write">
                  <TokenCreate />
                </AdminRoute>
              }
            />
            <Route
              path="tokens/authorize-log"
              element={
                <AdminRoute requiredPermission="tokens:read">
                  <AuthorizeLog />
                </AdminRoute>
              }
            />
            <Route
              path="tokens/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="tokens:read">
                    <TokenDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="users"
              element={
                <AdminRoute requiredPermission="users:read">
                  <UsersPage />
                </AdminRoute>
              }
            />
            <Route
              path="users/new"
              element={
                <AdminRoute requiredPermission="users:write">
                  <UserCreate />
                </AdminRoute>
              }
            />
            <Route
              path="users/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="users:read">
                    <UserDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="reports"
              element={
                <AdminRoute requiredPermission="reports:read">
                  <Reports />
                </AdminRoute>
              }
            />
            <Route element={<FeatureGate feature="supportCases" />}>
              <Route path="support-cases" element={<SupportCases />} />
              <Route path="support-cases/new" element={<SupportCaseCreate />} />
              <Route
                path="support-cases/:id"
                element={
                  <RecordPage>
                    <SupportCaseDetail />
                  </RecordPage>
                }
              />
            </Route>
            <Route
              path="ai/insights"
              element={
                <AdminRoute requiredPermission="aiInsights:read">
                  <AiInsights />
                </AdminRoute>
              }
            />
            <Route
              path="ai/insights/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="aiInsights:read">
                    <AiInsightDetail />
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route path="roaming" element={<RoamingLayout />}>
              <Route
                index
                element={
                  <AllSiteRoute fallbackTo="/roaming/locations">
                    <RoamingPartners />
                  </AllSiteRoute>
                }
              />
              <Route
                path="partners"
                element={
                  <AllSiteRoute fallbackTo="/roaming/locations">
                    <RoamingPartners />
                  </AllSiteRoute>
                }
              />
              <Route path="locations" element={<RoamingLocations />} />
              <Route path="sessions" element={<RoamingSessions />} />
              <Route path="cdrs" element={<RoamingCdrs />} />
              <Route
                path="tariffs"
                element={
                  <AllSiteRoute fallbackTo="/roaming/locations">
                    <RoamingTariffs />
                  </AllSiteRoute>
                }
              />
              <Route
                path="history"
                element={
                  <AllSiteRoute fallbackTo="/roaming/locations">
                    <RoamingHistory />
                  </AllSiteRoute>
                }
              />
            </Route>
            <Route element={<FeatureGate feature="roaming" />}>
              <Route
                path="roaming/partners/new"
                element={
                  <AdminRoute requiredPermission="roaming:write">
                    <AllSiteRoute>
                      <RoamingPartnerCreate />
                    </AllSiteRoute>
                  </AdminRoute>
                }
              />
              <Route
                path="roaming/partners/:id"
                element={
                  <RecordPage>
                    <AllSiteRoute>
                      <RoamingPartnerDetail />
                    </AllSiteRoute>
                  </RecordPage>
                }
              />
              <Route
                path="roaming/tariffs/new"
                element={
                  <AdminRoute requiredPermission="roaming:write">
                    <AllSiteRoute>
                      <RoamingTariffMappingCreate />
                    </AllSiteRoute>
                  </AdminRoute>
                }
              />
              <Route
                path="roaming/tariffs/:id"
                element={
                  <RecordPage>
                    <AllSiteRoute>
                      <RoamingTariffMappingDetail />
                    </AllSiteRoute>
                  </RecordPage>
                }
              />
            </Route>
            <Route path="firmware-campaigns/new" element={<FirmwareCampaignCreate />} />
            <Route
              path="firmware-campaigns/:id"
              element={
                <RecordPage>
                  <FirmwareCampaignDetail />
                </RecordPage>
              }
            />
            <Route
              path="firmware-campaigns/:id/progress"
              element={
                <RecordPage>
                  <FirmwareCampaignProgressDetail />
                </RecordPage>
              }
            />
            <Route path="smart-charging" element={<SmartChargingTemplates />} />
            <Route path="smart-charging/new" element={<SmartChargingTemplateCreate />} />
            <Route
              path="smart-charging/:id"
              element={
                <RecordPage>
                  <SmartChargingTemplateDetail />
                </RecordPage>
              }
            />
            <Route
              path="smart-charging/pushes/:pushId"
              element={
                <RecordPage>
                  <SmartChargingPushDetail />
                </RecordPage>
              }
            />
            <Route path="station-configurations/new" element={<ConfigTemplateCreate />} />
            <Route
              path="station-configurations/:id"
              element={
                <RecordPage>
                  <ConfigTemplateDetail />
                </RecordPage>
              }
            />
            <Route
              path="station-configuration-pushes/:pushId"
              element={
                <RecordPage>
                  <ConfigTemplatePushDetail />
                </RecordPage>
              }
            />
            <Route
              path="conformance/:runId"
              element={
                <RecordPage>
                  <ConformanceDetail />
                </RecordPage>
              }
            />
            <Route path="certificates" element={<Certificates />} />
            <Route path="certificates/batches/new" element={<CertificateBatchCreate />} />
            <Route
              path="certificates/batches/:id"
              element={
                <RecordPage>
                  <CertificateBatchDetail />
                </RecordPage>
              }
            />
            <Route path="notifications" element={<NotificationRules />} />
            <Route
              path="logs"
              element={
                <AllSiteRoute>
                  <AccessLogs />
                </AllSiteRoute>
              }
            />
            <Route path="audit" element={<Audit />} />
            <Route
              path="settings"
              element={
                <AdminRoute>
                  <Settings />
                </AdminRoute>
              }
            />
            <Route
              path="settings/invoice-templates"
              element={
                <AdminRoute requiredPermission="settings.invoiceTemplates:read">
                  <AllSiteRoute>
                    <InvoiceTemplates />
                  </AllSiteRoute>
                </AdminRoute>
              }
            />
            <Route
              path="settings/invoice-templates/new"
              element={
                <AdminRoute requiredPermission="settings.invoiceTemplates:write">
                  <AllSiteRoute>
                    <InvoiceTemplateNew />
                  </AllSiteRoute>
                </AdminRoute>
              }
            />
            <Route
              path="settings/invoice-templates/:id"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="settings.invoiceTemplates:read">
                    <AllSiteRoute>
                      <InvoiceTemplateDetail />
                    </AllSiteRoute>
                  </AdminRoute>
                </RecordPage>
              }
            />

            <Route
              path="settings/legal-documents/:key"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="legalDocuments:read">
                    <AllSiteRoute>
                      <LegalDocumentDetail />
                    </AllSiteRoute>
                  </AdminRoute>
                </RecordPage>
              }
            />
            <Route
              path="settings/legal-documents/:key/versions/:number"
              element={
                <RecordPage>
                  <AdminRoute requiredPermission="legalDocuments:read">
                    <AllSiteRoute>
                      <LegalDocumentVersion />
                    </AllSiteRoute>
                  </AdminRoute>
                </RecordPage>
              }
            />

            <Route path="profile" element={<Profile />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      <UnsavedChangesQuestion />
    </>
  );
}

// One route for the whole app: the pages stay in `AppRoutes`. A router object (not
// BrowserRouter) lets the page ask before a navigation leaves unsaved changes.
// The boundary sits inside the route too: the router catches a page that fails before the outer one
// and shows a page of its own, in English.
const router = createBrowserRouter([
  {
    path: '*',
    element: (
      <ErrorBoundary>
        <AppRoutes />
      </ErrorBoundary>
    ),
  },
]);

export function App(): React.JSX.Element {
  const hydrate = useAuth((s) => s.hydrate);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <MutationErrorToasts />
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
