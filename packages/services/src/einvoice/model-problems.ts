// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * What an e-invoice model can miss for its format: the EN 16931 and XRechnung
 * terms the operator's data must supply, and the sums against the invoice row.
 * The failure record stores these; the metrics collector exports them as the
 * `reason` label and maps anything else to `other`, so the label stays bounded.
 */
export const EINVOICE_MODEL_PROBLEMS = [
  'seller_country_code',
  'seller_address',
  'seller_tax_id',
  'seller_email',
  'seller_phone',
  'buyer_country_code',
  'buyer_address',
  'buyer_email',
  'buyer_vat_id',
  'seller_endpoint',
  'buyer_endpoint',
  'buyer_legal_id',
  'tax_category',
  'exemption_reason',
  'no_lines',
  'totals_mismatch',
] as const;

export type EInvoiceModelProblem = (typeof EINVOICE_MODEL_PROBLEMS)[number];
