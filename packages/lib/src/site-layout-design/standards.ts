// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Dimensions the site layout designer's templates and tools use, in meters,
// each with its source; a derived value says how it was derived.

import type { BuildingStyle } from './kinds.js';

const FT = 0.3048;
const IN = 0.0254;

/**
 * Angled parking (City of Federal Way, WA, Bulletin No. 042 "Parking Lot Design
 * Criteria", 2011, dimension table: 9 ft stalls; "curb length" along the
 * aisle, "row width" the stall depth across it, one-way aisle):
 * https://www.federalwaywa.gov/sites/default/files/Documents/Department/CD/Planning/Land%20Use%20Apps%20and%20Info%20Handouts/042%20Parking%20Lot%20Design%20Criteria.pdf
 * The 90 degree stall and its two-way aisle stay the layout's own
 * (`STANDARD_DIMENSIONS`: 2.6 by 5.5 m, 7.3 m), the values today's sites use.
 */
export const ANGLED_PARKING = {
  60: { curbLengthM: 10.5 * FT, depthM: 20 * FT, aisleOneWayM: 18 * FT },
  45: { curbLengthM: 12.8 * FT, depthM: 19 * FT, aisleOneWayM: 13 * FT },
  30: { curbLengthM: 18 * FT, depthM: 17 * FT, aisleOneWayM: 11 * FT },
} as const;

/** The 90 degree stall and two-way aisle of today's layout (`STANDARD_DIMENSIONS` of the shared site layout library). */
export const STALL_90 = { widthM: 2.6, depthM: 5.5, aisleTwoWayM: 7.3 } as const;

/**
 * Garage column grid: at least three stalls between column faces (IStructE,
 * Design recommendations for multi-storey and underground car parks, 4th
 * edition 2011, 4.3.5 and Figure 4.2), here three of today's 2.6 m stalls.
 * Column 24 by 24 in, the typical precast parking structure column (Wells,
 * Parking Structure Design Details, 2026, p. 2: "typical column size of
 * 24 x 24 in", larger at the exterior of multi-level structures),
 * https://wells.build/wp-content/uploads/2026/01/Wells-Parking-Structure-Design-Details.pdf
 */
export const GARAGE_GRID = {
  stallsBetweenColumns: 3,
  columnM: 24 * IN,
} as const;

/**
 * Clear height in a parking garage: 7 ft (2134 mm), IBC 2021 Section 406.2.2;
 * van-accessible spaces, their aisles and routes 98 in, 2010 ADA Standards 502.5.
 */
export const CLEAR_HEIGHT = { carM: 2.134, vanAccessibleM: 98 * IN } as const;

/**
 * Garage ramps (IStructE 4th edition 2011, Table 4.4, 4.3.8, Table 4.6):
 * a straight ramp rising more than 3.0 m at 1:10 at most, transitions of at
 * least 3.0 m at half the ramp gradient, a one-way straight ramp 3.00 m wide.
 * Storey rise 10 ft (CCDC Boise, Parking Structure Design Guidelines, August
 * 2016, p. 15: "a minimum floor-to-floor height of about ten feet"), and
 * 11 ft for a level holding a van-accessible space (BJC HealthCare, Parking
 * Standards 603.201, 2018, 2.01.A: "no less than 11'-0""), whose 8 ft 2 in
 * clearance (University of Michigan design guideline 5.6; 98 in, 2010 ADA
 * Standards 502.5) does not fit under a 10 ft rise once the structure depth
 * is taken off.
 * https://www.cityoflfp.gov/DocumentCenter/View/7697/Excerpts-from-Boise-Parking-Structure-Design-Guidelines
 * https://legacy.bjc.org/Portals/0/603.201.pdf
 */
export const GARAGE_RAMP = {
  maxSlope: 1 / 10,
  transitionM: 3.0,
  laneOneWayM: 3.0,
  storeyRiseM: 10 * FT,
  vanAccessibleStoreyRiseM: 11 * FT,
} as const;

/**
 * Truck charging (CharIN, Charging Site Recommendations for CCS and MCS,
 * V1.0, 2025-07-08, 3.3.1.5 to 3.3.1.8): a drive-through bay at least 19 m
 * long and 4.7 to 5.05 m wide, exit roads 9 to 13 m wide, 5 m drive-through height.
 */
export const TRUCK_BAY = { lengthM: 19, widthM: 5.05, exitRoadM: 9, clearHeightM: 5 } as const;

/** Clearance under a canopy over a forecourt: 13 ft 6 in, IBC 2021 Section 406.7.2. */
export const CANOPY_CLEAR_HEIGHT_M = 13.5 * FT;

/**
 * Residential: a garage space 10 by 20 ft (City of Santa Paula, CA and City
 * of San Gabriel, CA zoning codes, interior garage space); a driveway at
 * least 10 ft wide (City of San Bernardino, CA development code).
 */
export const RESIDENTIAL = {
  garageSpaceWidthM: 10 * FT,
  garageSpaceDepthM: 20 * FT,
  drivewayM: 10 * FT,
} as const;

/**
 * Markings (MUTCD 11th Edition, December 2023): a crosswalk at least 6 ft wide
 * (Section 3C.03 paragraph 05), a stop line 12 to 24 in wide (Section 3B.19
 * paragraph 05). The lane arrow is the scene's own 3 m arrow.
 */
export const MARKINGS = { crosswalkM: 6 * FT, stopLineM: 12 * IN, arrowM: 3 } as const;

/** A walkway at least 1.2 m wide (National Highways, eHGV truckstop technical supplementary guidance). */
export const WALKWAY_M = 1.2;

/** A parking lot speed bump 1 to 2 ft long, up to 6 in high (FHWA Traffic Calming ePrimer, Module 3). */
export const SPEED_BUMP = { lengthM: 2 * FT, heightM: 6 * IN } as const;

/**
 * A garage wall 10 in thick, the precast spandrel of the Wells parking
 * structure details (Wells 2026, pp. 8 and 9, "10 in precast spandrel").
 */
export const WALL_M = 10 * IN;

/**
 * The stair core, derived (no published typical footprint found): two
 * flights side by side between landings. Stairs 44 in wide (IBC 2021 Section
 * 1011.2; CCDC Boise 2016 p. 28: "The minimum stair width in parking
 * structures is 44 in", two stairs at least), landings as deep as the stair
 * is wide up to 48 in (IBC 2021 Section 1011.6), risers at most 7 in and
 * treads at least 11 in (IBC 2021 Section 1011.5.2). A 10 ft storey needs
 * 18 risers, 9 a flight, so 8 treads of 11 in a flight: 2 x 44 in wide,
 * 8 x 11 in plus two 44 in landings deep.
 */
export const STAIR_CORE = { widthM: 2 * 44 * IN, depthM: (8 * 11 + 2 * 44) * IN } as const;

/**
 * The hoistway of a 3,500 lb passenger elevator, the minimum car a parking
 * structure guide asks (CCDC Boise 2016 p. 28): 8 ft 6 in wide by 6 ft 11 in
 * deep (Otis Gen3 hoistway dimensional data, 2025, p. 3, front opening,
 * non-seismic), https://www.otis.com/documents/d/otis-2/gen3-elevator-hoistway-dimensional-data
 */
export const ELEVATOR_CORE = { widthM: (8 * 12 + 6) * IN, depthM: (6 * 12 + 11) * IN } as const;

/**
 * Building type footprints (length along the facade by depth) and overall
 * heights the palette drops. Houses are derived from the Census median new
 * single-family home, 2,146 sq ft (Characteristics of New Housing 2024): a
 * ranch holds about 1,900 sq ft on one floor (60 by 32 ft), a two-story
 * 1,200 sq ft a floor (40 by 30 ft), the garage house a 50 by 32 ft house
 * beside its 24 by 24 ft garage. A townhouse row is four 20 by 40 ft units
 * (ULI; plan libraries). The retail store is a strip of four 25 by 70 ft bays;
 * the convenience store 3,000 sq ft (NACS 2023 average 3,041 sq ft), 60 by
 * 50 ft; the warehouse a small depot of 120 by 108 ft (derived from the MBTA
 * bus facility guideline's 12 by 45 ft per bus and 18 ft lanes); the
 * apartment block 64 ft deep (two 29 ft units across a 6 ft corridor,
 * derived), 150 ft long. The office is the generated office building's lot.
 * Heights are each model's ridge or parapet top.
 */
export const BUILDING_FOOTPRINTS = {
  office: { lengthM: 24, depthM: 16, heightM: 8 },
  retail_store: { lengthM: 100 * FT, depthM: 70 * FT, heightM: 20 * FT },
  convenience_store: { lengthM: 60 * FT, depthM: 50 * FT, heightM: 20 * FT },
  warehouse: { lengthM: 120 * FT, depthM: 108 * FT, heightM: 34 * FT },
  apartment_block: { lengthM: 150 * FT, depthM: 64 * FT, heightM: 43 * FT },
  ranch_house: { lengthM: 60 * FT, depthM: 32 * FT, heightM: 19 * FT },
  two_story_house: { lengthM: 40 * FT, depthM: 30 * FT, heightM: 28 * FT },
  garage_house: { lengthM: 74 * FT, depthM: 32 * FT, heightM: 19 * FT },
  townhouse_row: { lengthM: 80 * FT, depthM: 40 * FT, heightM: 40 * FT },
} as const satisfies Record<BuildingStyle, { lengthM: number; depthM: number; heightM: number }>;

/**
 * A sign on a wall: the 18 by 12 in plate of the MUTCD's parking regulatory
 * signs laid landscape (MUTCD 11th Edition, Table 2B-1, R7-113: 12 x 18 in),
 * its bottom 7 ft above the ground where people walk or park under it (Section
 * 2A.15, paragraph 06). The plate stands 13 mm off the wall (derived: a 1/2 in
 * standoff of common wall-mount brackets).
 * https://mutcd.fhwa.dot.gov/pdfs/11th_Edition/Chapter2b.pdf
 */
export const WALL_SIGN = {
  widthM: 18 * IN,
  heightM: 12 * IN,
  bottomM: 7 * 12 * IN,
  standoffM: 0.5 * IN,
} as const;

/** The space a wall sign keeps under the top of a wall too short for 7 ft, in meters (derived: 2 in). */
export const WALL_SIGN_TOP_GAP_M = 2 * IN;

/** How far from a wall face a wall sign dropped or dragged snaps onto it, in meters (derived: about a step). */
export const WALL_SNAP_M = 2;

/**
 * Surface texture tiles, in meters: a modular brick course of 8 by 2 2/3 in
 * with its 3/8 in joint (ASTM C216 modular brick, 7 5/8 x 2 1/4 in plus the
 * joint), stone blocks 0.6 by 0.3 m, wood boards 0.15 m wide, metal ribs every
 * 0.2 m (derived from common corrugated wall panels), concrete board-formed
 * at 1.2 m (derived: a 4 ft form panel).
 */
export const SURFACE_TILE = {
  brick: { widthM: 8 * IN, courseM: (8 / 3) * IN },
  stoneM: { widthM: 0.6, heightM: 0.3 },
  woodBoardM: 0.15,
  metalRibM: 0.2,
  concreteFormM: 1.2,
} as const;

/**
 * Depot gatehouse (the guard booth that controls the bus access road; City of
 * Winnipeg, RFP 555-2015 Appendix E, Transit Satellite Garage Required Feature
 * List and Design Guidelines, Table 1 items 4 and 7: "Access route for buses
 * is to be controlled by a guardhouse", the staff lot by a barrier arm),
 * https://legacy.winnipeg.ca/finance/findata/matmgt/documents/2015/555-2015/555-2015_Appendix_E_Transit_Satellite_Garage_Required_Feature_List_and_Design_Guidelines.pdf
 * The booth is the 6 ft by 8 ft 3 in by 8 ft interior prefabricated guard
 * booth of the class (Panel Built QuickShip QSGB68 data sheet: 2 by 2 in
 * welded steel base, four 8 ft tall walls, 3 in insulated roof with a built-in
 * gutter, two fixed windows and one slider, one half glass door, a full
 * width counter), https://www.cisco-eagle.com/uploads/PanelBuilt/Guard-Booth-Info.pdf
 * Door 36 by 84 in (Panel Built 6 by 8 ft booth listing, Global Industrial).
 * Derived: walls 2 in thick (the steel skins and core; no thickness given),
 * the counter and window sills at 42 in (a standing counter), window heads
 * at the 84 in door head, a 4 in roof overhang carrying the gutter, a 6 in
 * curbed island 18 in wider than the booth each side, 1.2 m longer in front
 * (the barrier cabinet and a bollard) and 0.6 m behind.
 * The arm closes one 4.3 m bus lane (Winnipeg Table 1 items 18 and 37: bus
 * doors 4.3 by 4.3 m; Table 2 lane widths "accommodate overhead garage doors
 * 4.30 m in width"), within the 2.5 to 5.0 m boom range of `BARRIER`.
 */
export const GATEHOUSE = {
  interior: { widthM: 6 * FT, lengthM: 8 * FT + 3 * IN, heightM: 8 * FT },
  wallM: 2 * IN,
  baseM: 2 * IN,
  roofM: 3 * IN,
  overhangM: 4 * IN,
  door: { widthM: 36 * IN, heightM: 84 * IN },
  sillM: 42 * IN,
  headM: 84 * IN,
  island: { curbM: 6 * IN, sideM: 18 * IN, frontM: 1.2, backM: 0.6 },
  laneM: 4.3,
} as const;

/** The gatehouse booth's outside size and its island, from `GATEHOUSE`. */
export function gatehouseFootprint(): {
  boothWidthM: number;
  boothLengthM: number;
  widthM: number;
  lengthM: number;
} {
  const g = GATEHOUSE;
  const boothWidthM = g.interior.widthM + 2 * g.wallM;
  const boothLengthM = g.interior.lengthM + 2 * g.wallM;
  return {
    boothWidthM,
    boothLengthM,
    widthM: boothWidthM + 2 * g.island.sideM,
    lengthM: boothLengthM + g.island.frontM + g.island.backM,
  };
}

/**
 * Bus wash bay (MBTA, Design Guideline for Bus Maintenance Facilities, 1st
 * Edition, December 2020, 4.3.3 Bus Wash Bays and Appendix B: an automatic
 * drive-through wash in a bay 28 by 75 ft, a high-lifting 14 by 14 ft
 * sectional overhead door with view panels, two bollards at the jambs of each
 * door, a trench drain down the center of the bay, tire guides, a pre-wet
 * arch, four brushes, post rinse and final rinse arches and drying blowers,
 * epoxy painted masonry walls; Table 3.2-1: 16 ft overhead clearance),
 * https://d2o8eokdkim9o8.cloudfront.net/sites/default/files/2021-06/2021-06-08-mbta-revised-bus-maintenance-facility-design-guideline_0.pdf
 * The bus is 3.4 m high (the scene's 12 m city bus); the brushes reach
 * 3.6 m (derived: the bus height plus 0.2 m). Derived: 8 in masonry walls,
 * the roof line 3 ft over the clearance (the structure), a 2 ft parapet,
 * brushes 0.45 m in radius, the arches 1.2 m in from the doors and 6 m apart.
 */
export const BUS_WASH = {
  widthM: 28 * FT,
  lengthM: 75 * FT,
  clearM: 16 * FT,
  structureM: 3 * FT,
  parapetM: 2 * FT,
  wallM: 8 * IN,
  door: { widthM: 14 * FT, heightM: 14 * FT },
  brush: { radiusM: 0.45, heightM: 3.6 },
  archInM: 1.2,
  archPitchM: 6,
} as const;

/**
 * Bus maintenance bay building (MBTA, Design Guideline for Bus Maintenance
 * Facilities, 1st Edition, December 2020, Table 3.2-1: 21 ft clear over a
 * maintenance bay with lifts; bays 18 ft minimum, 20 ft preferred for a
 * center bay and 25 ft for an end bay; 57 ft, 60 ft recommended, for a 40 ft
 * bus; 3.2.8 bollards at the exterior of every overhead door; inspection bays
 * with overhead doors on each end for pass-through operation and personnel
 * doors with view panels), the bus doors 4.3 by 4.3 m (City of Winnipeg RFP
 * 555-2015 Appendix E, Table 1 item 37; 14 by 14 ft in MBTA Table 3.2-1 for
 * fueling and wash bays). Derived: the roof line 4 ft over the clearance (the
 * structure, as `WAREHOUSE`), a 2 ft parapet, a 4 ft concrete base wall under
 * ribbed metal cladding, three bays (25, 20 and 25 ft) by default.
 */
export const MAINTENANCE_BAY = {
  centerBayM: 20 * FT,
  endBayM: 25 * FT,
  lengthM: 60 * FT,
  clearM: 21 * FT,
  structureM: 4 * FT,
  parapetM: 2 * FT,
  baseWallM: 4 * FT,
  door: { widthM: 4.3, heightM: 4.3 },
  defaultBays: 3,
} as const;

/** The widths of the bays a maintenance building `widthM` wide holds: end bays at 25 ft, center bays at 20 ft, scaled to fit. */
export function maintenanceBayWidths(widthM: number): number[] {
  const m = MAINTENANCE_BAY;
  const n =
    widthM < 2 * m.endBayM
      ? 1
      : Math.min(12, 2 + Math.floor((widthM - 2 * m.endBayM) / m.centerBayM + 1e-6));
  const nominal =
    n === 1 ? [widthM] : [m.endBayM, ...Array<number>(n - 2).fill(m.centerBayM), m.endBayM];
  const sum = nominal.reduce((a, b) => a + b, 0);
  return nominal.map((v) => (v * widthM) / sum);
}

/**
 * Staff parking at a bus depot (MBTA, Design Guideline for Bus Maintenance
 * Facilities, 1st Edition, December 2020, 3.1.12.1 "Onsite employee parking
 * shall be provided" and Appendix B: employee parking 9 by 18 ft per space;
 * City of Winnipeg RFP 555-2015 Appendix E, Table 1 items 6 and 7: dedicated
 * staff parking, its access controlled by a barrier arm). A precast wheel stop
 * at each stall head (`WHEEL_STOP`) and a STAFF PARKING plate on the 12 by
 * 18 in RESERVED PARKING sign at the row's end (`ROAD_SIGN_PLATES`); ten
 * stalls by default (derived: one row).
 */
export const STAFF_PARKING = { stallWidthM: 9 * FT, stallDepthM: 18 * FT, spaces: 10 } as const;

/**
 * Depot perimeter fence: chain link, black vinyl coated, at least 6 ft
 * (MBTA, Design Guideline for Bus Maintenance Facilities, 1st Edition,
 * December 2020, 3.1.15.1), here 7 ft of 2 in diamond mesh fabric of #9 gage
 * wire under 1 ft of three strands of barbed wire (PacifiCorp substation
 * specification 02815 Cantilever Slide Gate, 2.2 and 2.4: an 8 ft gate, its
 * bottom 7 ft fabric and its top 1 ft three strands of security wire, matching
 * the adjacent fence), https://pscdocs.utah.gov/electric/20docs/2003505/A-7.10.3_Section_02815_Cantilever_Slide_Gate.pdf
 * Line posts at most 10 ft apart (Chain Link Fence Manufacturers Institute,
 * Wind Load Guide for the Selection of Line Post and Line Post Spacing, 2018,
 * worked examples: "use 10'-0"" c/c). Derived: 2-3/8 in line posts, 2-7/8 in
 * terminal posts and a 1-5/8 in top rail (the common pipe sizes of commercial
 * chain link framework), the bottom tension wire 2 in over grade.
 */
export const DEPOT_FENCE = {
  fabricM: 7 * FT,
  wireM: 1 * FT,
  meshM: 2 * IN,
  postPitchM: 10 * FT,
  linePostM: 2.375 * IN,
  terminalPostM: 2.875 * IN,
  topRailM: 1.625 * IN,
  clearM: 2 * IN,
} as const;

/**
 * Cantilever slide gate of the depot fence (vehicle gates are lift or slide
 * gates, MBTA 3.1.15.1): the counterbalance half the opening, at least 4 ft;
 * two roller posts with two rollers each and a latch post; uprights 4 to 6 ft
 * apart, 5 ft adequate; the fabric only over the opening part plus 6 in;
 * roller posts 4 in OD up to a 20 ft opening for gates 6 ft high and one size
 * up for taller gates, so 6-5/8 in for this 8 ft gate (Hoover Fence, Chain
 * Link Cantilever Gate Installation Manual),
 * https://www.hooverfence.com/mas_assets/theme/hooverfence/pdfs/cantilever-gate-installation.pdf
 * ASTM F1184-03 asked at least 40 percent of the opening for the
 * counterbalance; 3/8 in diagonal truss rods (PacifiCorp 02815, 2.6).
 * Derived: a 20 ft opening by default (a 14 ft bus door lane, Winnipeg Table 1
 * item 18, plus 3 ft each side), a 4 in latch post (one size under the roller
 * posts), a 2 in frame, the bottom rail 3 in over grade, the second roller
 * post 0.3 m inside the tail end.
 */
export const SLIDE_GATE = {
  openingM: 20 * FT,
  minCounterbalanceM: 4 * FT,
  rollerPostM: 6.625 * IN,
  latchPostM: 4 * IN,
  frameM: 2 * IN,
  trussRodM: 0.375 * IN,
  uprightPitchM: 5 * FT,
  fabricPastM: 6 * IN,
  bottomM: 3 * IN,
  secondPostInM: 0.3,
} as const;

/**
 * Slide gate operator of the depot sliding gate (MBTA 3.1.15.1 asks for
 * motorized vehicle gates). A commercial slide gate operator class, the
 * LiftMaster CSL24UL as reference: chassis 15.6 in W x 25.1 in H x 19.5 in D,
 * 140 lb, rated for gates up to 50 ft long or 1,500 lb, UL 325 class I to IV
 * (CSL24UL product guide and data sheet,
 * https://cdn.shopify.com/s/files/1/1320/8633/files/CSL24UL_Data_Sheet.pdf);
 * standard installation near the gate's front roller, at least 4 in between
 * the gate and the output sprocket, on a reinforced concrete pad or a post
 * (CSL24UL installation manual,
 * https://www.manualowl.com/m/LiftMaster/CSL24UL/Manual/529669); a pad at
 * least 21 x 21 in (Linear GSLG-A installation manual,
 * https://www.manualslib.com/manual/2252559/Linear-Gslg-A.html?page=5).
 * Derived: the default 20 ft gate with its 10 ft counterbalance is a 30 ft
 * leaf, inside the 50 ft rating, so the class size fits; width along the gate
 * 15.6 in and depth away from it 19.5 in (orientation not stated); the pad 24
 * x 24 in (the chassis plus about 2 in a side, over the 21 in minimum), 4 in
 * over grade; the sprocket 4 in across for #41 chain (the data sheet's chain),
 * its center 12 in over the pad, two 2.5 in idlers 4.7 in either side; the
 * chain drawn 10 mm high (a #41 roller chain plate); the cover top falling 2
 * in to the back to shed rain; the operator's middle 0.45 m past the front
 * roller post toward the tail.
 */
export const GATE_OPERATOR = {
  widthM: 15.6 * IN,
  heightM: 25.1 * IN,
  depthM: 19.5 * IN,
  baseM: 1.5 * IN,
  topFallM: 2 * IN,
  padM: 24 * IN,
  padHeightM: 4 * IN,
  gateGapM: 4 * IN,
  sprocketM: 4 * IN,
  idlerM: 2.5 * IN,
  idlerXM: 4.7 * IN,
  sprocketYM: 12 * IN,
  chainM: 0.01,
  pastRollerM: 0.45,
} as const;

/** The counterbalance of a slide gate over an opening `openingM` wide: half the opening, at least 4 ft. */
export function slideGateCounterbalanceM(openingM: number): number {
  return Math.max(SLIDE_GATE.minCounterbalanceM, openingM / 2);
}

/**
 * Garden planting bed (City of Portland Zoning Code 33.248.020 and .030,
 * Landscaping and Screening: L1 asks two high or three low shrubs per 400 sq
 * ft beside the trees, ground cover over the rest planted on triangular
 * spacing, Figure 248-3 on 12 in centers, mulch only under plants; L2 low
 * shrubs form a 3 ft high screen; shrubs at least the one gallon size),
 * https://www.portland.gov/sites/default/files/code/248-landscape_0.pdf
 * Derived: low shrubs 3 ft high and 3 ft across on a 4 ft triangular grid
 * (denser than the L1 minimum, the spread plus 1 ft), every third one in
 * bloom, kept 2 ft inside the edge; the bed 2 in over grade inside a 4 in
 * steel edging; 300 shrubs at most a bed.
 */
export const PLANTING_BED = {
  shrubHeightM: 3 * FT,
  shrubSpreadM: 3 * FT,
  shrubPitchM: 4 * FT,
  insetM: 2 * FT,
  bedM: 2 * IN,
  edgingM: 4 * IN,
  maxShrubs: 300,
} as const;

/**
 * Pond (Cambridge City Council, SuDS Design and Adoption Guide, part 13,
 * Ponds: permanent water at most 1,200 mm deep, banks down to the water's
 * edge at 1 in 3 at most, and below the water line a 1 in 3 slope to an
 * underwater bench 150 mm deep for emergent plants), after the SUDS Manual,
 * https://www.cambridge.gov.uk/media/5470/suds-design-and-adoption-guide-part-13.pdf
 * Derived: the 150 mm drop at 1 in 3 is 0.45 m wide, the bench 1 m wide, the
 * slope from 0.15 to 1.2 m at 1 in 3 is 3.15 m wide; rocks of 0.2 to 0.4 m
 * along the edge every 0.4 m; clumps of reeds on the bench every 1.5 m.
 */
export const POND = {
  maxDepthM: 1.2,
  benchDepthM: 0.15,
  slope: 3,
  benchWidthM: 1,
  rockPitchM: 0.4,
  reedPitchM: 1.5,
} as const;

/**
 * Bench (2010 ADA Standards 903: a seat 42 in long minimum and 20 to 24 in
 * deep, its top 17 to 19 in above the ground, back support 42 in long minimum
 * from 2 in at most above the seat to 18 in at least above it, 2-1/2 in at
 * most behind the seat's rear edge),
 * https://www.access-board.gov/ada/chapter/ch09/
 * Derived: 6 ft long (a common site bench, longer than the minimum), the seat
 * 20 in deep at 18 in high, the back from 2 to 19 in over the seat and 2 in
 * behind it, two cast end frames, slats 3-1/2 in.
 */
export const BENCH = {
  lengthM: 6 * FT,
  seatDepthM: 20 * IN,
  seatHeightM: 18 * IN,
  backFromM: 2 * IN,
  backToM: 19 * IN,
  backGapM: 2 * IN,
  slatM: 3.5 * IN,
} as const;
