// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The number of an RFID card as a driver types it. The API refuses what this refuses.

export const RFID_CARD_NUMBER_MIN = 4;
export const RFID_CARD_NUMBER_MAX = 64;
export const RFID_CARD_NUMBER_PATTERN = /^[a-zA-Z0-9-]+$/;

/** Printed numbers often come in groups ("04 A2 B3"): spaces are not part of the number. */
export function normalizeRfidCardNumber(typed: string): string {
  return typed.replace(/\s/g, '');
}

/** What is wrong with a typed number, null for a good one. */
export function rfidCardNumberProblem(typed: string): 'required' | 'length' | 'characters' | null {
  const number = normalizeRfidCardNumber(typed);
  if (number === '') return 'required';
  if (number.length < RFID_CARD_NUMBER_MIN || number.length > RFID_CARD_NUMBER_MAX) return 'length';
  return RFID_CARD_NUMBER_PATTERN.test(number) ? null : 'characters';
}

/**
 * A number to store. A station sends the number of an RFID card without spaces, so a card stored
 * with them would never start a charge. Other ids (an eMAID, a vehicle id) only lose the ends.
 */
export function storedTokenValue(typed: string, tokenType: string): string {
  return tokenType === 'ISO14443' || tokenType === 'ISO15693'
    ? normalizeRfidCardNumber(typed)
    : typed.trim();
}
