// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The OCPP identity of a station: 1 to 128 identifierString characters (OCPP
 * 2.1 Part 2 and the 1.6 CiString identities). It is the last part of the
 * address a station connects to (`wss://host/<identity>`), so the OCPP server
 * refuses a connection under any other name: a space, a slash or a letter with
 * an accent can never connect.
 */
export const STATION_IDENTITY = /^[A-Za-z0-9*\-_=:+|@.]{1,128}$/;
