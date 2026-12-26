// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Model paint of the 3D site layout (the ground, the lot, the building and the models, not
// status colors). `haze` is the grass as it reads in the distance: the fog and
// the background, so the ground fills the stage to its edges. The legend reads
// the AC and DC accents without loading three.js.
export const SCENE_COLORS = {
  light: {
    asphalt: '#707274',
    grass: '#6b8546',
    grassDark: '#527436',
    grassLight: '#6f9c48',
    haze: '#9db985',
    concrete: '#aaa9a3',
    curb: '#b2b1ab',
    paint: '#ebeae5',
    shell: '#e8ebef',
    signPlate: '#f8fafc',
    signText: '#1f2937',
    transformer: '#5f7a63',
    transformerFin: '#536b57',
    // A dry-type unit's ANSI 61 gray ("Enclosure Finish: ANSI 61 Grey", Hammond Sentinel G
    // selection guide), in sRGB by eye: the standard names a Munsell color, no RGB value.
    dryTransformer: '#a7aca8',
    dryTransformerVent: '#3b4148',
    switchboard: '#9aa3ad',
    switchboardDoor: '#a9b1ba',
    building: '#d9d3c7',
    buildingBase: '#8f8a82',
    buildingTrim: '#5b6470',
    window: '#4a5b66',
    // Weathered granule surfaced roll roofing.
    roofMembrane: '#8b8c89',
    sidewalk: '#afaea8',
    // Building types of the layout designer: asphalt shingles, house siding,
    // brick, ribbed metal cladding, painted doors.
    roofShingle: '#5c5a57',
    siding: '#dcd9cf',
    sidingAlt: '#b9c4cc',
    brick: '#9b5a44',
    metalCladding: '#aab3bc',
    houseDoor: '#6e3f2c',
    rollDoor: '#c3c8cd',
    battery: '#e5e7eb',
    batteryVent: '#9ca3af',
    solarCell: '#1e3a5f',
    solarFrame: '#cbd5e1',
    // Landscaping of the layout designer: bark mulch, pond water deep and shallow.
    bark: '#75675a',
    leaves: '#5f733d',
    fencePost: '#7d5a38',
    mulch: '#5a4030',
    water: '#1f4e63',
    waterShallow: '#8aa889',
  },
  dark: {
    asphalt: '#3a3e43',
    grass: '#43542f',
    grassDark: '#273f1f',
    grassLight: '#3a5730',
    haze: '#3a4a34',
    concrete: '#6f7783',
    curb: '#7d848f',
    paint: '#d9dbd8',
    shell: '#c9ced6',
    signPlate: '#d9dde3',
    signText: '#111827',
    transformer: '#4a6250',
    transformerFin: '#3f5545',
    dryTransformer: '#7b807c',
    dryTransformerVent: '#262b31',
    switchboard: '#6b737d',
    switchboardDoor: '#78808a',
    building: '#6e6a63',
    buildingBase: '#55524d',
    buildingTrim: '#3b424b',
    window: '#1a242c',
    roofMembrane: '#4f5253',
    sidewalk: '#737a84',
    roofShingle: '#2e3136',
    siding: '#77736a',
    sidingAlt: '#5f6a72',
    brick: '#5e372a',
    metalCladding: '#626a72',
    houseDoor: '#45281c',
    rollDoor: '#6f757b',
    battery: '#b8bec7',
    batteryVent: '#6b7280',
    solarCell: '#16304f',
    solarFrame: '#94a3b8',
    bark: '#4a4139',
    leaves: '#33481f',
    fencePost: '#4d3a28',
    mulch: '#3a2a20',
    water: '#12303d',
    waterShallow: '#4b6650',
  },
  bollard: '#d4a017',
  // Dark grey powder coat and plastic: about 5 percent reflectance, never black, so
  // door edges, vents and sleeves show on it. `seam` is the gap between two panels.
  dark1: '#3a3f46',
  seam: '#15181c',
  rubber: '#2b2e32',
  // Connector handles: charcoal housing, black face insert, silver plated
  // contacts, a mid grey latch, ring or button, and the holster housing.
  connectorShell: '#4a5058',
  connectorInsert: '#17191c',
  connectorContact: '#d3d7dc',
  connectorTrim: '#6b737d',
  holster: '#3b4047',
  glass: '#0b1220',
  carGlass: '#3a4650',
  carWindow: '#1c262d',
  screenGlow: '#1d3a6e',
  rim: '#b8bec7',
  headlight: '#f1f5f9',
  taillight: '#b91c1c',
  chargePort: '#16a34a',
  /** Reserved sign border and traffic cone (the reserved and maintenance hues). */
  signBorder: '#f97316',
  cone: '#f26a1b',
  coneBand: '#f4f4f2',
  signPost: '#838a92',
  /**
   * Hot-dip galvanized steel of the solar carport frame (matte zinc gray; a
   * screen approximation, no source gives a color).
   */
  galvanizedSteel: '#a4abb2',
  // Grey silicone polymer post insulators of the depot pantograph linkages.
  insulator: '#7a8088',
  // Bare copper contact pads and shoes.
  copper: '#b87333',
  /** Bloom of the flowering shrubs and a park bench's wood slats (screen colors). */
  bloom: '#c2577a',
  benchWood: '#9a6a3f',
  /** Wash brush cloth of the designer's bus wash bay (a screen color, no source gives one). */
  washBrush: '#2f6fb3',
  /** The back of a sign blank (bare aluminum). */
  signBack: '#9ca3af',
  /**
   * The red of a regulatory parking sign legend (R7-113). The MUTCD fixes the
   * color by the FHWA Color Specifications for Retroreflective Sign and
   * Pavement Marking Materials (23 CFR 655 Appendix to Subpart F; MUTCD 11th
   * Edition Section 2A.06 paragraph 01); this is a
   * screen approximation, not the specification.
   */
  signRegulatoryRed: '#c8102e',
  /** The black legend of the California tow-away sign (the statute sets no color). */
  signInk: '#111111',
  /**
   * The blue ground of the European parking sign (Zeichen 314, E-12.1): the
   * fill of the official StVO drawing, RAL 5017 traffic blue (screen value).
   */
  signParkingBlue: '#154889',
  /** The ring of a prohibition sign (a screen approximation of RAL 3020 traffic red). */
  signRed: '#c1121c',
  /** The white of the European parking sign faces and plates. */
  signFaceWhite: '#ffffff',
  warning: '#facc15',
  /** Lit interiors behind the building windows in the dark theme. */
  windowLight: '#f3d9a4',
  warningInk: '#111827',
  /** Load management links: panel and circuit feeders, and the station drops. */
  linkFeeder: '#22d3ee',
  linkStation: '#38bdf8',
  /** Charger hardware: bezels, locks, cable glands, anchor bolts (brushed steel). */
  chargerMetal: '#8d959e',
  /** The reflective band on a pipe bollard (white sheeting). */
  reflectiveBand: '#f1f3f5',
  /** The emergency stop push button head on a charger front. */
  emergencyStop: '#c62828',
  terminalBody: '#374151',
  terminalScreen: '#3b82f6',
  terminalOnline: '#22c55e',
  terminalOffline: '#6b7280',
  /** Unpainted white panels of large vehicles: a semi trailer's van body, bus roof pods. */
  vehiclePanel: '#eceff2',
} as const;
