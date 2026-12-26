// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The pages Google Analytics may learn of, by route pattern: Google gets the pattern, never
 * the web address. A page not listed sends nothing.
 * Every route of App.tsx is here or in PAGES_WITHOUT_ANALYTICS (analytics-pages.test.ts).
 */
export const ANALYTICS_PAGES = [
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/privacy-policy',
  '/terms-of-service',
  '/legal/:key',
  '/charge/:stationId/:evseId',
  '/charge/:stationId',
  '/web/charge/:stationId/:evseId',
  '/web/charge/:stationId',
  '/charge/:stationId/:evseId/checkout',
  '/location/:siteId',
  '/activity',
  '/activity/statement',
  '/account',
  '/account/personal',
  '/account/security',
  '/account/notifications',
  '/account/home-cards',
  '/account/invoices',
  '/account/invoices/:id',
  '/account/legal',
  '/account/data',
  '/fleet-invitations',
  '/sessions',
  '/sessions/:id',
  '/reservations',
  '/reservations/new',
  '/reservations/new/:stationId',
  '/reservations/:id',
  '/support',
  '/support/new',
  '/support/:id',
  '/payment-methods',
  '/rfid-cards',
  '/vehicles',
  '/favorites',
  '/station-watches',
  '/start',
  '/start/:stationId',
  '/scan',
] as const;

/**
 * Pages a secret link opens (its token is in the web address) or that take part in a sign-in
 * or a payment: Google's script does not run there.
 */
export const PAGES_WITHOUT_ANALYTICS = [
  '/verify-email',
  '/reset-password',
  '/activate',
  '/join-fleet',
  '/mfa-setup',
  '/payments/return',
  '/payout-onboarding',
  '/payout-onboarding/return',
  '/guest-session/:sessionToken',
  // The code of a dynamic QR code is in the web address. The page goes on to /charge.
  '/qr/*',
  '/web/qr/*',
  // Goes on to /account/security.
  '/profile',
] as const;
