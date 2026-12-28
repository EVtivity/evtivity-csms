// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Routes, Route, useSearchParams } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/query';
import { useAuth } from '@/lib/auth';
import { AnalyticsConsent } from '@/components/AnalyticsConsent';
import { useGtag } from '@/hooks/use-gtag';
import { RecordPage } from '@/components/RecordPage';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ToastProvider } from '@/components/ui/toast';
import { Layout } from '@/components/Layout';
import { ProtectedRoute } from '@/components/ProtectedRoute';
import { VerifiedRoute } from '@/components/VerifiedRoute';
import { RequireSupport } from '@/components/RequireSupport';
import { Login } from '@/pages/Login';
import { Register } from '@/pages/Register';
import { ForgotPassword } from '@/pages/ForgotPassword';
import { ResetPassword } from '@/pages/ResetPassword';
import { Activate } from '@/pages/Activate';
import { JoinFleet } from '@/pages/JoinFleet';
import { MfaSetup } from '@/pages/MfaSetup';
import { PaymentReturn } from '@/pages/PaymentReturn';
import { PayoutOnboarding, PayoutOnboardingReturn } from '@/pages/PayoutOnboarding';

const VerifyEmail = lazy(() =>
  import('@/pages/VerifyEmail').then((m) => ({ default: m.VerifyEmail })),
);
const Home = lazy(() => import('@/pages/Home').then((m) => ({ default: m.Home })));
const Sessions = lazy(() => import('@/pages/Sessions').then((m) => ({ default: m.Sessions })));
const SessionDetail = lazy(() =>
  import('@/pages/SessionDetail').then((m) => ({ default: m.SessionDetail })),
);
const Activity = lazy(() => import('@/pages/Activity').then((m) => ({ default: m.Activity })));
const MonthlyStatement = lazy(() =>
  import('@/pages/MonthlyStatement').then((m) => ({ default: m.MonthlyStatement })),
);
const Account = lazy(() => import('@/pages/Account').then((m) => ({ default: m.Account })));
const FleetInvitations = lazy(() =>
  import('@/pages/FleetInvitations').then((m) => ({ default: m.FleetInvitations })),
);
const Invoices = lazy(() => import('@/pages/Invoices').then((m) => ({ default: m.Invoices })));
const InvoiceDetail = lazy(() =>
  import('@/pages/InvoiceDetail').then((m) => ({ default: m.InvoiceDetail })),
);
const PersonalInfo = lazy(() =>
  import('@/pages/PersonalInfo').then((m) => ({ default: m.PersonalInfo })),
);
const Security = lazy(() => import('@/pages/Security').then((m) => ({ default: m.Security })));
const NotificationPrefs = lazy(() =>
  import('@/pages/NotificationPrefs').then((m) => ({ default: m.NotificationPrefs })),
);
const HomeScreen = lazy(() =>
  import('@/pages/HomeScreen').then((m) => ({ default: m.HomeScreen })),
);
const PaymentMethods = lazy(() =>
  import('@/pages/PaymentMethods').then((m) => ({ default: m.PaymentMethods })),
);
const QrLanding = lazy(() => import('@/pages/QrLanding').then((m) => ({ default: m.QrLanding })));
const ChargerLanding = lazy(() =>
  import('@/pages/ChargerLanding').then((m) => ({ default: m.ChargerLanding })),
);
const ChargerStationLanding = lazy(() =>
  import('@/pages/ChargerStationLanding').then((m) => ({
    default: m.ChargerStationLanding,
  })),
);
const GuestCheckout = lazy(() =>
  import('@/pages/GuestCheckout').then((m) => ({ default: m.GuestCheckout })),
);
const GuestSession = lazy(() =>
  import('@/pages/GuestSession').then((m) => ({ default: m.GuestSession })),
);
const ChargerSearch = lazy(() =>
  import('@/pages/ChargerSearch').then((m) => ({ default: m.ChargerSearch })),
);
const ScanQr = lazy(() => import('@/pages/ScanQr').then((m) => ({ default: m.ScanQr })));
const ChargerDetail = lazy(() =>
  import('@/pages/ChargerDetail').then((m) => ({ default: m.ChargerDetail })),
);
const Reservations = lazy(() =>
  import('@/pages/Reservations').then((m) => ({ default: m.Reservations })),
);
const ReservationDetail = lazy(() =>
  import('@/pages/ReservationDetail').then((m) => ({ default: m.ReservationDetail })),
);
const ReservationSearch = lazy(() =>
  import('@/pages/ReservationSearch').then((m) => ({ default: m.ReservationSearch })),
);
const RfidCards = lazy(() => import('@/pages/RfidCards').then((m) => ({ default: m.RfidCards })));
const Vehicles = lazy(() => import('@/pages/Vehicles').then((m) => ({ default: m.Vehicles })));
const Favorites = lazy(() => import('@/pages/Favorites').then((m) => ({ default: m.Favorites })));
const Watching = lazy(() => import('@/pages/Watching').then((m) => ({ default: m.Watching })));
const SupportCases = lazy(() =>
  import('@/pages/SupportCases').then((m) => ({ default: m.SupportCases })),
);
const SupportCaseDetail = lazy(() =>
  import('@/pages/SupportCaseDetail').then((m) => ({ default: m.SupportCaseDetail })),
);
const NewSupportCase = lazy(() =>
  import('@/pages/NewSupportCase').then((m) => ({ default: m.NewSupportCase })),
);
const PrivacyPolicy = lazy(() =>
  import('@/pages/PrivacyPolicy').then((m) => ({ default: m.PrivacyPolicy })),
);
const AccountData = lazy(() =>
  import('@/pages/AccountData').then((m) => ({ default: m.AccountData })),
);
const LegalDocument = lazy(() =>
  import('@/pages/LegalDocument').then((m) => ({ default: m.LegalDocument })),
);
const LegalInformation = lazy(() =>
  import('@/pages/LegalInformation').then((m) => ({ default: m.LegalInformation })),
);
const TermsOfService = lazy(() =>
  import('@/pages/TermsOfService').then((m) => ({ default: m.TermsOfService })),
);
const LocationDetail = lazy(() =>
  import('@/pages/LocationDetail').then((m) => ({ default: m.LocationDetail })),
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

// The emailed link (?token=) verifies without a session, so it works on any device and
// after the session expired. Without a token the page asks a signed-in driver to check
// their inbox, inside the app layout.
function VerifyEmailGate(): React.JSX.Element {
  const [searchParams] = useSearchParams();
  if (searchParams.has('token')) return <Outlet />;
  return (
    <ProtectedRoute>
      <Layout />
    </ProtectedRoute>
  );
}

export function App(): React.JSX.Element {
  const hydrate = useAuth((s) => s.hydrate);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <BrowserRouter>
            <GtagLoader />
            <AnalyticsConsent />
            <Suspense fallback={SuspenseFallback}>
              <Routes>
                {/* Public routes */}
                <Route path="/verify-email" element={<VerifyEmailGate />}>
                  <Route index element={<VerifyEmail />} />
                </Route>
                <Route path="/login" element={<Login />} />
                <Route path="/register" element={<Register />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/reset-password" element={<ResetPassword />} />
                <Route path="/activate" element={<Activate />} />
                <Route path="/join-fleet" element={<JoinFleet />} />
                <Route path="/mfa-setup" element={<MfaSetup />} />
                <Route path="/payments/return" element={<PaymentReturn />} />
                <Route path="/payout-onboarding" element={<PayoutOnboarding />} />
                <Route path="/payout-onboarding/return" element={<PayoutOnboardingReturn />} />
                <Route path="/privacy-policy" element={<PrivacyPolicy />} />
                <Route path="/terms-of-service" element={<TermsOfService />} />
                <Route
                  path="/legal/:key"
                  element={
                    <RecordPage>
                      <LegalDocument />
                    </RecordPage>
                  }
                />
                <Route path="/qr/*" element={<QrLanding />} />
                <Route
                  path="/charge/:stationId/:evseId"
                  element={
                    <RecordPage>
                      <ChargerLanding />
                    </RecordPage>
                  }
                />
                <Route
                  path="/charge/:stationId"
                  element={
                    <RecordPage>
                      <ChargerStationLanding />
                    </RecordPage>
                  }
                />
                {/* The same pages on the browser-only path: the mobile app's link files list
                    /qr/ and /charge/ only, so a browser opened by the app on /web/ keeps the
                    page instead of handing it back to the app. */}
                <Route path="/web/qr/*" element={<QrLanding />} />
                <Route
                  path="/web/charge/:stationId/:evseId"
                  element={
                    <RecordPage>
                      <ChargerLanding />
                    </RecordPage>
                  }
                />
                <Route
                  path="/web/charge/:stationId"
                  element={
                    <RecordPage>
                      <ChargerStationLanding />
                    </RecordPage>
                  }
                />
                <Route
                  path="/charge/:stationId/:evseId/checkout"
                  element={
                    <RecordPage>
                      <GuestCheckout />
                    </RecordPage>
                  }
                />
                <Route
                  path="/guest-session/:sessionToken"
                  element={
                    <RecordPage>
                      <GuestSession />
                    </RecordPage>
                  }
                />
                <Route
                  path="/location/:siteId"
                  element={
                    <RecordPage>
                      <LocationDetail />
                    </RecordPage>
                  }
                />

                {/* Authenticated routes */}
                <Route
                  element={
                    <ProtectedRoute>
                      <Layout />
                    </ProtectedRoute>
                  }
                >
                  {/* Requires verified email */}
                  <Route element={<VerifiedRoute />}>
                    <Route index element={<Home />} />
                    <Route path="activity" element={<Activity />} />
                    <Route path="activity/statement" element={<MonthlyStatement />} />
                    <Route path="account" element={<Account />} />
                    <Route path="account/personal" element={<PersonalInfo />} />
                    <Route path="account/security" element={<Security />} />
                    <Route path="account/notifications" element={<NotificationPrefs />} />
                    <Route path="account/home-cards" element={<HomeScreen />} />
                    <Route path="account/invoices" element={<Invoices />} />
                    <Route path="account/legal" element={<LegalInformation />} />
                    <Route path="account/data" element={<AccountData />} />
                    <Route path="fleet-invitations" element={<FleetInvitations />} />
                    <Route
                      path="account/invoices/:id"
                      element={
                        <RecordPage>
                          <InvoiceDetail />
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
                    <Route path="reservations" element={<Reservations />} />
                    <Route path="reservations/new" element={<ReservationSearch />} />
                    <Route
                      path="reservations/new/:stationId"
                      element={
                        <RecordPage>
                          <ChargerDetail mode="reserve" />
                        </RecordPage>
                      }
                    />
                    <Route
                      path="reservations/:id"
                      element={
                        <RecordPage>
                          <ReservationDetail />
                        </RecordPage>
                      }
                    />
                    <Route element={<RequireSupport />}>
                      <Route path="support" element={<SupportCases />} />
                      <Route path="support/new" element={<NewSupportCase />} />
                      <Route
                        path="support/:id"
                        element={
                          <RecordPage>
                            <SupportCaseDetail />
                          </RecordPage>
                        }
                      />
                    </Route>
                    <Route path="payment-methods" element={<PaymentMethods />} />
                    <Route path="rfid-cards" element={<RfidCards />} />
                    <Route path="vehicles" element={<Vehicles />} />
                    <Route path="favorites" element={<Favorites />} />
                    <Route path="station-watches" element={<Watching />} />
                    <Route path="profile" element={<Navigate to="/account/security" replace />} />
                    <Route path="start" element={<ChargerSearch />} />
                    <Route
                      path="start/:stationId"
                      element={
                        <RecordPage>
                          <ChargerDetail />
                        </RecordPage>
                      }
                    />
                    <Route path="scan" element={<ScanQr />} />
                    <Route path="*" element={<NotFound />} />
                  </Route>
                </Route>
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </ToastProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
