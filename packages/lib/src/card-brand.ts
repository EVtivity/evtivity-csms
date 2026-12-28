// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** A credit card brand as printed on the card ("visa" of the provider becomes "Visa"). */
export function formatCardBrand(brand: string | null | undefined): string {
  if (brand == null || brand === '') return '';
  return brand.charAt(0).toUpperCase() + brand.slice(1);
}
