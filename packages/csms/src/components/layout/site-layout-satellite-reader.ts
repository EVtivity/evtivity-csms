// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where a payment card reader mounts on a split system satellite: on the front face, centered,
// directly below
// the screen, in every region. Pure: no three.js.

import { READER_INTERFACE_ABOVE_MOUNT_M, type ReaderMountPoint } from './site-layout-grid';
import {
  SATELLITE_RFID_PAD,
  SPLIT_SATELLITE,
} from './regions/generic/site-layout-model-split-satellite';
import { RFID_PAD } from './regions/generic/site-layout-model-rfid-pad';
import { READER_SCENE_SCALE } from './regions/generic/site-layout-model-reader-parts';
import { SCREEN_READER } from './regions/generic/site-layout-model-reader-screen';

/**
 * The satellite reader: real satellites put the payment terminal on the
 * front face, centered below the screen (Alpitronic HYC1000 EV Dispenser,
 * Siemens SICHARGE FLEX; the Kempower Satellite v2 drawing dimensions it
 * 675 to 911 mm; payment terminal placement research, sections 1
 * and 3), the side walls holding the holsters and their cable turns. Its
 * card interface stays inside the German 0.85 to 1.05 m (CIAG 1.0 5.1.1.1)
 * and the US 15 to 48 in (2010 ADA Standards 308.2, 308.3). Derived: under
 * the screen the front plate holds the RFID pad (its centre 1.05 m, its
 * bottom 0.994 m), so the reader stands under the pad, 10 mm clear: the
 * screen reader's body (0.132 m high at the scene scale, centred on the
 * interface) tops out at 0.984 m, its interface at 0.918 m; one place for
 * one- and two-cable satellites. Its bracket stands on the front plate's
 * face (6 mm proud of the body).
 */
export const SATELLITE_READER = {
  gapM: 0.01,
  interfaceM:
    SATELLITE_RFID_PAD[1] -
    (RFID_PAD.windowM / 2 + RFID_PAD.bezelM) -
    0.01 -
    (SCREEN_READER.heightM * READER_SCENE_SCALE) / 2,
  plateFaceM: 0.006,
} as const;

/** Where a card reader mounts on a satellite, in its own frame (its front +z): front centre, below the screen. */
export function satelliteReaderMount(): ReaderMountPoint {
  return {
    x: 0,
    y: SATELLITE_READER.interfaceM - READER_INTERFACE_ABOVE_MOUNT_M,
    z: SPLIT_SATELLITE.depthM / 2 + SATELLITE_READER.plateFaceM,
    turnY: 0,
  };
}
