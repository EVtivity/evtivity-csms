// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The 3D view of the site Layout tab and of the dashboard Site Layout widget
// (view only). Both load it with React.lazy, so three.js
// (site-layout-scene.ts) is fetched only when a 3D view shows.

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { signTexts, type SignTexts } from './regions/us/site-layout-sign-faces';
import { createPortal } from 'react-dom';
import { type RoadSignSet, type SiteRegion } from '@evtivity/lib/site-region';
import { Keyboard, List, Maximize2, Minimize2, Scan, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  type LayoutPowerEquipment,
  type PlacedLayoutSettings,
  type SiteLayoutSettings,
} from '@evtivity/lib/site-layout';
import { stationStateColor } from '@evtivity/lib/charger-status';
import { resolveCssColor } from '@/lib/css-color';
import { LiveOcppButton, LiveOcppWindow, useCanViewLiveOcpp } from './LiveOcppCommands';
import { LayoutLoadButton, LayoutLoadWindow } from './LayoutLoadWindow';
import type { LoadManagementStation } from './site-layout-data';
import { Button } from '@/components/ui/button';
import { createSiteScene } from './site-layout-scene';
import type { SceneCameraView, SceneLayout, SiteScene } from './site-layout-scene-types';
import type { LayoutStation } from './StationCard';
import { type HierarchyLinkNode } from './site-layout-links';
import type { LayoutInsight } from './site-layout-data';
import { SessionLayoutPopup } from './SessionLayoutPopup';
import {
  LayoutStationList,
  LayoutSummaryChip,
  nextStationInState,
  type SummaryState,
} from './LayoutStationList';
import { type LayoutTerminal } from './layout-terminals';
import { StationLayoutPopup } from './StationLayoutPopup';
import { ChargerScreenHover } from './ChargerScreenHover';
import { useChargerPlateColors } from './use-station-thumbnail';
import { parseScreenHoverKey } from './site-layout-screen-text';
import { STAGE_HEIGHT_CLASS } from './site-layout-stage';
import { type AccessibleHolders, type StationPose } from './site-layout-placement';
import { layoutChargerName, layoutStationIdOf } from './site-layout-units';
import { type ChargerStyleId } from './site-layout-charger-styles';
import { useStageFullScreen } from './use-stage-full-screen';
import { useLayoutKeyboardNav } from './use-layout-keyboard-nav';
import { useTwoFingers } from './use-two-fingers';
import { useLayoutWheelNav } from './use-layout-wheel-nav';
import { LayoutKeyboardHelp } from './LayoutKeyboardHelp';
import { cn } from '@/lib/utils';
import { useSiteSceneView } from './use-site-scene-view';
import { SceneLabels, sceneAvatars } from './SceneLabels';
import { emptyOverhead, placeOverhead, popupAreaWidth } from './site-layout-overhead';

export interface SiteLayout3DProps {
  stations: readonly LayoutStation[];
  /**
   * The site type, the lot and the power equipment at its positions (effective
   * settings with the equipment rows joined, pending edits included,
   * `placePowerEquipment`).
   */
  settings: PlacedLayoutSettings;
  /** Payment terminals paired to each station (by internal station ID). */
  terminals: ReadonlyMap<string, readonly LayoutTerminal[]>;
  /**
   * The site's panels and circuits (the Load Management tab), null when the
   * caller may not read them (no equipment, no links). The equipment shows
   * whether or not load management is on.
   */
  hierarchy: readonly HierarchyLinkNode[] | null;
  /**
   * The site's transformers and energy assets (GET /v1/sites/{id}
   * powerEquipment): the kVA of each step-down transformer on its label.
   */
  equipment?: LayoutPowerEquipment | undefined;
  /**
   * Load management is on at the site: the cable runs, their live power glow
   * and flow, and the live draw on the equipment labels show only then. Off,
   * the equipment labels show the name and rating only.
   */
  loadManaged: boolean;
  /** The company logo for the back panels of the chargers. */
  logoUrl: string | null;
  /** The region of the site's country (`siteRegion`): its regulations decide the site assets. */
  region?: SiteRegion;
  /** Whose road signs stand on the site (`roadSignSet`; the region's when absent). */
  roadSigns?: RoadSignSet | undefined;
  /** The site is in California: its stalls add the Vehicle Code 22511 tow-away sign. */
  california?: boolean;
  /** Bumped by Fit to View. */
  fitKey: number;
  currentDrawKw: (stationId: string) => number | undefined;
  allocatedLimitKw: (stationId: string) => number | null | undefined;
  /** The browser could not create a WebGL context: the parent shows the 2D view. */
  onUnavailable: () => void;
  /** Where Fit to View puts the camera (default `overview`). */
  cameraView?: SceneCameraView;
  /** The stage height classes (default: the Layout tab stage). */
  stageClassName?: string;
  /** Renders while true (default); false pauses the frame loop (off screen). A hidden tab pauses it too. */
  active?: boolean;
  /** View only (the dashboard): the hint names what a click does not do. */
  viewOnly?: boolean;
  /** One finger on the drawing scrolls the page, two move the view (a card in a page); never in full screen. */
  pageScroll?: boolean;
  /** A double click or double tap frames a charger or equipment (default); the site layout designer has its own. */
  doubleClickFocus?: boolean;
  /** A click on a charger opens its popup (default); the site layout designer's Edit mode turns it off. */
  stationPopups?: boolean;
  /** Draws the state marker over each charger (default true; off while the site layout designer edits). */
  stationMarkers?: boolean;
  /** Panels the site layout designer moved, by panel id; the links route to them. */
  panelPoints?: ReadonlyMap<string, { x: number; z: number }> | undefined;
  /**
   * The site layout designer's toolbar slot: the station list and keyboard help
   * buttons render there (their panels open under the toolbar), not over the stage.
   */
  stageButtonsTarget?: HTMLElement | null | undefined;
  /** The full screen button (default); the designer puts its whole stage in full screen instead. */
  fullScreenButton?: boolean;
  /**
   * Draws the station list and keyboard buttons in the toolbar slot (the
   * designer's own tool buttons, with their names); absent, the plain icons.
   */
  renderStageButton?:
    | ((b: {
        key: 'list' | 'keys';
        label: string;
        icon: LucideIcon;
        pressed: boolean;
        onClick: () => void;
      }) => React.ReactNode)
    | undefined;
  /** Where each panel stands by default (the site layout designer moves them from there). */
  onPanels?:
    | ((panels: ReadonlyArray<{ id: string; name: string; x: number; z: number }>) => void)
    | undefined;
  /** Open AI insights by internal station id (only with aiInsights:read). */
  insights?: ReadonlyMap<string, readonly LayoutInsight[]> | undefined;
  /** A replayed day shows (Layout tab): no insight markers of today; avatars and session popups follow the replayed sessions. */
  replaying?: boolean;
  /** The replayed moment (ISO 8601), for the time a session has run; absent live. */
  replayedAt?: string | undefined;
  /**
   * Shown at the bottom of the stage while it is full screen (the day replay
   * bar of the Layout tab, which otherwise sits above the stage).
   */
  fullScreenFooter?: React.ReactNode | undefined;
  /** The stage went full screen (true) or back (false). */
  onFullScreenChange?: ((fullScreen: boolean) => void) | undefined;
  /** The site whose live OCPP messages the stage can show (the Layout tab, live only). */
  liveOcppSiteId?: string | undefined;
  /** The load management station items; with load management on, the Load Management window shows them. */
  loadStations?: readonly LoadManagementStation[] | undefined;
  /** The load management stations, for the most a charger can draw; not the window with their bars. */
  powerStations?: readonly LoadManagementStation[] | undefined;
  /** A designed floor drawn in place of the generated ground (the site layout designer only). */
  designed?: SceneLayout['designed'] | undefined;
  /** The charger style picked per station id (the site layout designer only; absent: the automatic model). */
  chargerStyles?: ReadonlyMap<string, ChargerStyleId> | undefined;
  /**
   * Where a designed floor has each charger, by view id (the site layout
   * designer only): one that stands elsewhere than the generated layout has it
   * is drawn there, its car, cable, signs and links with it.
   */
  stationPoses?: ReadonlyMap<string, StationPose> | undefined;
  /** The chargers of a saved design's accessible spaces, by view id (`accessOf`). */
  accessibleHolders?: AccessibleHolders | undefined;
  /**
   * The layout before spots were added for stations a saved design does not
   * hold (`TypeLayout.ground`): the switchboards keep standing beside it.
   */
  groundSettings?: SiteLayoutSettings | undefined;
  /**
   * Turns the view to a station, near enough to frame `sizeM` meters round it, and opens its popup, once per `n` (the
   * designer's Browser: its station list is the one list of the stage).
   */
  focusRequest?: { id: string; n: number; sizeM: number } | null | undefined;
  /** The site's Local Controllers and their styles (the site layout designer only). */
  controllers?: SceneLayout['controllers'] | undefined;
  /** The scene once built and null when disposed (the site layout designer's camera and picking). */
  onScene?: ((scene: SiteScene | null) => void) | undefined;
  /** Where the live buttons start, in px from the top: under the designer's view cube. */
  liveButtonsTop?: number | undefined;
}

/** The Live OCPP Commands and Load Management windows in the designer: left of the view cube and the live buttons. */
// Never so wide that the station details (17.5rem and their margins) find no room beside it.
const DESIGNER_WINDOW_CLASS =
  'top-28 max-h-[calc(100%-14rem)] sm:left-auto sm:right-44 sm:max-w-[max(24rem,calc(100%-30rem))]';

function readTheme(signs: SignTexts, plateColors: { ac: string; dc: string }) {
  return {
    signs,
    plateColors,
    virtualColors: {
      reserved: resolveCssColor(stationStateColor('reserved')),
      maintenance: resolveCssColor(stationStateColor('maintenance')),
    },
    dark: document.documentElement.classList.contains('dark'),
    primary: resolveCssColor('hsl(var(--primary))'),
    destructive: resolveCssColor('hsl(var(--destructive))'),
  };
}

/** Whether the browser tab is visible; the scene pauses while it is hidden. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const onChange = (): void => {
      setVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      document.removeEventListener('visibilitychange', onChange);
    };
  }, []);
  return visible;
}

function primaryPointerIsCoarse(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export default function SiteLayout3D({
  stations: layoutStations,
  settings,
  terminals: stationTerminals,
  hierarchy,
  equipment,
  loadManaged,
  logoUrl,
  region = 'us',
  roadSigns,
  california = false,
  fitKey,
  currentDrawKw,
  allocatedLimitKw,
  onUnavailable,
  cameraView = 'overview',
  stageClassName = STAGE_HEIGHT_CLASS,
  active = true,
  viewOnly = false,
  pageScroll = false,
  doubleClickFocus = true,
  stationPopups = true,
  stationMarkers = true,
  panelPoints,
  onPanels,
  stageButtonsTarget,
  renderStageButton,
  fullScreenButton = true,
  insights,
  replaying = false,
  replayedAt,
  fullScreenFooter,
  onFullScreenChange,
  liveOcppSiteId,
  loadStations,
  powerStations,
  designed,
  chargerStyles,
  stationPoses,
  accessibleHolders,
  groundSettings,
  focusRequest = null,
  controllers,
  onScene,
  liveButtonsTop,
}: SiteLayout3DProps): React.JSX.Element {
  const { t } = useTranslation();
  const view = useSiteSceneView({
    stations: layoutStations,
    settings,
    terminals: stationTerminals,
    hierarchy,
    equipment,
    loadManaged,
    region,
    roadSigns,
    california,
    currentDrawKw,
    panelPoints,
    onPanels,
    designed,
    chargerStyles,
    stationPoses,
    accessibleHolders,
    groundSettings,
    controllers,
  });
  const { stations, terminals, unitOf, flows, sceneLayout } = view;
  // The live draw and limit are the station's: a unit charger shows none of its own
  // (the station's figures never stand as one unit's).
  const unitLiveDrawKw = useCallback(
    (id: string) => (unitOf.has(id) ? undefined : currentDrawKw(id)),
    [unitOf, currentDrawKw],
  );
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<SiteScene | null>(null);
  // The markers, labels and popups over the scene, placed by the frame loop.
  const overheadRef = useRef(emptyOverhead());
  // The station under a mouse or pen pointer (its 3D model or its marker): the tooltip.
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  // The charger screen under the pointer: its magnified copy (`ChargerScreenHover`).
  const [screenHover, setScreenHover] = useState<ReturnType<typeof parseScreenHoverKey>>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The station whose session popup shows (opened from its driver avatar).
  const [sessionStationId, setSessionStationId] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const keyboardHelpId = useId();
  const pageVisible = usePageVisible();
  const onUnavailableRef = useRef(onUnavailable);
  const onSceneRef = useRef(onScene);
  // The sign texts in the viewer's language; the textures redraw when it changes.
  const signs = signTexts(t);
  const signsKey = JSON.stringify(signs);
  const signsRef = useRef(signs);
  // The charger plate colors of the company branding.
  const plateColors = useChargerPlateColors();
  const plateRef = useRef(plateColors);

  const sceneLayoutRef = useRef(sceneLayout);
  const cameraViewRef = useRef(cameraView);
  const doubleClickFocusRef = useRef(doubleClickFocus);

  // Create the scene once; the effects below feed it.
  useEffect(() => {
    const stage = stageRef.current;
    if (stage == null) return;
    let scene: SiteScene;
    try {
      scene = createSiteScene(
        stage,
        {
          reducedMotion: prefersReducedMotion(),
          view: cameraViewRef.current,
          doubleClickFocus: doubleClickFocusRef.current,
        },
        {
          onPick: (id) => {
            setSelectedId(id);
          },
          onEquipmentHover: (key) => {
            overheadRef.current.hoveredEquipment = key;
            setScreenHover(parseScreenHoverKey(key));
          },
          onHover: (id) => {
            overheadRef.current.hovered = id;
            setHoveredId(id);
          },
          onFrame: () => {
            if (sceneRef.current != null)
              placeOverhead(sceneRef.current, stage, overheadRef.current);
          },
        },
      );
    } catch {
      // fail-open: the browser refused a WebGL context, so the parent shows the 2D view with a note
      onUnavailableRef.current();
      return;
    }
    sceneRef.current = scene;
    scene.setTheme(readTheme(signsRef.current, plateRef.current));
    scene.setLayout(sceneLayoutRef.current);
    scene.fit();
    onSceneRef.current?.(scene);
    // Rebuild the colors when the theme changes.
    const observer = new MutationObserver(() => {
      scene.setTheme(readTheme(signsRef.current, plateRef.current));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      observer.disconnect();
      scene.dispose();
      sceneRef.current = null;
      onSceneRef.current?.(null);
    };
  }, []);

  useEffect(() => {
    sceneLayoutRef.current = sceneLayout;
    sceneRef.current?.setLayout(sceneLayout);
  }, [sceneLayout]);

  useEffect(() => {
    sceneRef.current?.setLogo(logoUrl);
  }, [logoUrl]);

  useEffect(() => {
    overheadRef.current.stationCount = stations.length;
  }, [stations.length]);

  // A marker is no part of the canvas: hovering it draws no frame that would place the tooltip.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (hoveredId == null || stage == null || sceneRef.current == null) return;
    placeOverhead(sceneRef.current, stage, overheadRef.current);
  }, [hoveredId]);

  // The Browser's pick (a station or a Local Controller): once per request, on the floor that holds it.
  const focusId = focusRequest?.id ?? null;
  const focusN = focusRequest?.n ?? 0;
  const focusSizeM = focusRequest?.sizeM ?? null;
  useEffect(() => {
    if (focusId == null) return;
    sceneRef.current?.focus(focusId, focusSizeM);
    setSessionStationId(null);
    // A Local Controller has no details to open.
    setSelectedId(sceneLayoutRef.current.stations.some((s) => s.id === focusId) ? focusId : null);
  }, [focusId, focusN, focusSizeM]);

  // Live power on the links: restyled in place, no rebuild.
  useEffect(() => {
    sceneRef.current?.setLinkFlow(flows?.segments ?? new Map<string, number>());
  }, [flows, sceneLayout]);

  useEffect(() => {
    onSceneRef.current = onScene;
  }, [onScene]);

  // The charger plates follow the branding.
  useEffect(() => {
    if (plateRef.current === plateColors) return;
    plateRef.current = plateColors;
    sceneRef.current?.setTheme(readTheme(signsRef.current, plateRef.current));
  }, [plateColors]);

  // The sign texts follow the UI language.
  useEffect(() => {
    if (JSON.stringify(signsRef.current) === signsKey) return;
    signsRef.current = JSON.parse(signsKey) as SignTexts;
    sceneRef.current?.setTheme(readTheme(signsRef.current, plateRef.current));
  }, [signsKey]);

  useEffect(() => {
    overheadRef.current.selected = selectedId;
    sceneRef.current?.setSelected(selectedId);
  }, [selectedId]);

  useEffect(() => {
    overheadRef.current.sessionStation = sessionStationId;
  }, [sessionStationId]);

  useEffect(() => {
    overheadRef.current.listOpen = listOpen;
  }, [listOpen]);

  useEffect(() => {
    if (fitKey > 0) sceneRef.current?.fit(true);
  }, [fitKey]);

  useEffect(() => {
    sceneRef.current?.setActive(active && pageVisible);
  }, [active, pageVisible]);

  const selected = stations.find((s) => s.id === selectedId) ?? null;
  const canViewLiveOcpp = useCanViewLiveOcpp();
  const [liveOcppOpen, setLiveOcppOpen] = useState(false);
  const liveOcppShown = liveOcppSiteId != null && canViewLiveOcpp;
  // The load window shares the OCPP window's place: one open at a time.
  const [loadOpen, setLoadOpen] = useState(false);
  const loadShown = liveOcppSiteId != null && loadManaged && loadStations != null;
  // An open popup makes room for a window that opens, and takes it back.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (stage == null || sceneRef.current == null) return;
    placeOverhead(sceneRef.current, stage, overheadRef.current);
  }, [liveOcppOpen, loadOpen]);
  // The details grow after they open (a reading, the reason of a fault), and a still scene
  // draws no frame that would place them again.
  const popupOpen = selectedId != null || sessionStationId != null;
  useEffect(() => {
    if (!popupOpen) return undefined;
    const observer = new ResizeObserver(() => {
      const stage = stageRef.current;
      if (stage != null && sceneRef.current != null) {
        placeOverhead(sceneRef.current, stage, overheadRef.current);
      }
    });
    for (const popup of [overheadRef.current.popup, overheadRef.current.sessionPopup]) {
      if (popup != null) observer.observe(popup);
    }
    return () => {
      observer.disconnect();
    };
  }, [popupOpen, selectedId, sessionStationId]);
  // A station clicked in the view filters the live OCPP window to it.
  const selectedOcppId = selected?.stationId ?? null;
  const liveOcppFocus = useMemo(
    () =>
      selectedId == null || selectedOcppId == null
        ? null
        : { id: layoutStationIdOf(selectedId), stationId: selectedOcppId },
    [selectedId, selectedOcppId],
  );
  // The driver avatar over a charging car shows live and on a replayed moment
  // (the replay carries the session's car and driver as live); the insight
  // marker is today's only.
  const avatars = sceneAvatars(stations);
  const sessionAvatar =
    sessionStationId == null
      ? null
      : (avatars.find((a) => a.key === sessionStationId && a.session != null) ?? null);
  const sessionStation = sessionAvatar?.station ?? null;
  const popupSession = sessionAvatar?.session ?? null;

  function openStation(id: string): void {
    setSessionStationId(null);
    setSelectedId(id);
  }

  // Full screen: the stage itself (labels, popups, the summary chip, the
  // station list and the footer are inside it). Escape closes an open popup
  // or the list first.
  const fullScreen = useStageFullScreen(
    stageRef,
    () =>
      overheadRef.current.selected == null &&
      overheadRef.current.sessionStation == null &&
      !overheadRef.current.listOpen,
  );
  const isFullScreen = fullScreen.mode !== 'off';
  // In the site layout designer the station list and keyboard buttons sit in its toolbar.
  const toolbarSlot = stageButtonsTarget != null;
  const portalTarget = (node: React.ReactNode): React.ReactNode =>
    stageButtonsTarget != null ? createPortal(node, stageButtonsTarget) : node;
  const stageButtonLook = toolbarSlot
    ? ({ variant: 'ghost', size: 'icon' } as const)
    : ({ variant: 'outline', size: 'icon-sm', className: 'bg-card shadow-xs' } as const);
  const onFullScreenChangeRef = useRef(onFullScreenChange);
  useEffect(() => {
    onFullScreenChangeRef.current = onFullScreenChange;
  });
  useEffect(() => {
    onFullScreenChangeRef.current?.(isFullScreen);
  }, [isFullScreen]);

  function focusStation(id: string): void {
    sceneRef.current?.focus(id);
    openStation(id);
  }

  // W, A, S, D, the arrows, Q, E, R, F, the zoom keys and Home move the camera
  // while the stage or a station marker has the focus.
  useLayoutKeyboardNav(stageRef, sceneRef, {
    reducedMotion: prefersReducedMotion(),
    acceptsTarget: (target) =>
      target === stageRef.current ||
      [...overheadRef.current.chips.values()].some((chip) => chip === target),
  });

  const fingerScrolls = pageScroll && !isFullScreen;
  useEffect(() => {
    sceneRef.current?.setPageScroll(fingerScrolls);
  }, [fingerScrolls]);

  // Two fingers on the view move it, also when one began on a marker.
  const fingers = useTwoFingers();
  // Two-finger swipe pans, pinch and a mouse wheel zoom (capture phase, so
  // the orbit controls' own wheel zoom never runs as well).
  useLayoutWheelNav(stageRef, sceneRef);
  // A touch screen as the main pointer: the hint names touch gestures.
  const touchHints = primaryPointerIsCoarse();

  function focusState(state: SummaryState): void {
    const next = nextStationInState(stations, state, selectedId);
    if (next != null) focusStation(next);
  }

  return (
    <div
      ref={stageRef}
      data-testid="site-layout-3d"
      data-full-screen={fullScreen.mode}
      tabIndex={0}
      role="application"
      aria-label={t('sites.layoutView.keyboard.stageLabel')}
      aria-describedby={keyboardHelpId}
      // The designer's own stage decides for all it holds.
      {...(toolbarSlot ? {} : { ...fingers.follow, onPointerDownCapture: fingers.onPointerDown })}
      className={cn(
        'relative w-full overflow-clip bg-background outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
        // Its own layers, except in the designer, whose bars its labels lie above.
        !toolbarSlot && 'isolate',
        fullScreen.mode === 'off' && ['rounded-lg border-2 border-dashed', stageClassName],
        fullScreen.mode === 'native' && 'h-full',
        fullScreen.mode === 'overlay' && 'fixed inset-0 z-[1000] h-dvh w-screen',
      )}
    >
      <SceneLabels
        overhead={overheadRef.current}
        view={view}
        region={region}
        loadManaged={loadManaged}
        stationMarkers={stationMarkers}
        replaying={replaying}
        insights={replaying ? undefined : insights}
        avatars={avatars}
        hoveredId={hoveredId}
        selectedId={selectedId}
        onHover={(id) => {
          overheadRef.current.hovered = id;
          setHoveredId(id);
        }}
        onStation={setSelectedId}
        onCenter={(id) => {
          sceneRef.current?.focus(id);
        }}
        onSession={(key) => {
          setSelectedId(null);
          setSessionStationId(key);
        }}
      />
      <div
        className={cn(
          'pointer-events-none absolute',
          // In the site layout designer the toolbar and Browser hold the top left: under the view cube.
          // (the phone layout too, whose toolbar slot is in a closed sheet).
          toolbarSlot || designed != null
            ? 'top-52 right-3'
            : cn('left-3 top-3', isFullScreen ? 'right-40' : 'right-32'),
        )}
        {...(toolbarSlot ? { 'data-stage-edge': 'right' } : {})}
        style={liveButtonsTop == null ? undefined : { top: liveButtonsTop }}
      >
        <div
          className={cn(
            'flex flex-col gap-1.5',
            toolbarSlot || designed != null ? 'items-end' : 'items-start',
          )}
        >
          <LayoutSummaryChip stations={stations} onFocusState={focusState} />
          {liveOcppShown && (
            <LiveOcppButton
              open={liveOcppOpen}
              onToggle={() => {
                setLiveOcppOpen((o) => !o);
                setLoadOpen(false);
              }}
            />
          )}
          {loadShown && (
            <LayoutLoadButton
              open={loadOpen}
              onToggle={() => {
                setLoadOpen((o) => !o);
                setLiveOcppOpen(false);
              }}
            />
          )}
        </div>
      </div>
      {portalTarget(
        <div className={toolbarSlot ? 'flex items-center' : 'absolute right-3 top-3 flex gap-1'}>
          {isFullScreen && (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="bg-card shadow-xs"
              aria-label={t('sites.layoutView.fitToView')}
              title={t('sites.layoutView.fitToView')}
              data-testid="site-layout-full-screen-fit"
              onClick={() => {
                sceneRef.current?.fit(true);
              }}
            >
              <Scan className="h-4 w-4" />
            </Button>
          )}
          {fullScreenButton && (
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="bg-card shadow-xs"
              aria-label={
                isFullScreen
                  ? t('sites.layoutView.exitFullScreen')
                  : t('sites.layoutView.fullScreen')
              }
              title={
                isFullScreen
                  ? t('sites.layoutView.exitFullScreen')
                  : t('sites.layoutView.fullScreen')
              }
              data-testid="site-layout-full-screen"
              onClick={() => {
                if (isFullScreen) fullScreen.exit();
                else fullScreen.enter();
              }}
            >
              {isFullScreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </Button>
          )}
          {toolbarSlot && renderStageButton != null ? (
            <>
              {renderStageButton({
                key: 'list',
                label: listOpen ? t('sites.layoutView.hideList') : t('sites.layoutView.showList'),
                icon: listOpen ? X : List,
                pressed: listOpen,
                onClick: () => {
                  setKeysOpen(false);
                  setListOpen((o) => !o);
                },
              })}
              {renderStageButton({
                key: 'keys',
                label: t('sites.layoutView.keyboard.button'),
                icon: Keyboard,
                pressed: keysOpen,
                onClick: () => {
                  setListOpen(false);
                  setKeysOpen((o) => !o);
                },
              })}
            </>
          ) : (
            <>
              <Button
                type="button"
                {...stageButtonLook}
                aria-pressed={listOpen}
                aria-label={
                  listOpen ? t('sites.layoutView.hideList') : t('sites.layoutView.showList')
                }
                title={listOpen ? t('sites.layoutView.hideList') : t('sites.layoutView.showList')}
                data-testid="site-layout-list-toggle"
                onClick={() => {
                  setKeysOpen(false);
                  setListOpen((o) => !o);
                }}
              >
                {listOpen ? <X className="h-4 w-4" /> : <List className="h-4 w-4" />}
              </Button>
              <Button
                type="button"
                {...stageButtonLook}
                aria-pressed={keysOpen}
                aria-expanded={keysOpen}
                aria-controls={keyboardHelpId}
                aria-label={t('sites.layoutView.keyboard.button')}
                title={t('sites.layoutView.keyboard.button')}
                data-testid="site-layout-keyboard-toggle"
                onClick={() => {
                  setListOpen(false);
                  setKeysOpen((o) => !o);
                }}
              >
                <Keyboard className="h-4 w-4" />
              </Button>
            </>
          )}
        </div>,
      )}
      <div
        className={
          toolbarSlot
            ? 'pointer-events-none absolute inset-x-0 top-12 bottom-0 *:pointer-events-auto'
            : 'contents'
        }
      >
        <LayoutKeyboardHelp id={keyboardHelpId} visible={keysOpen && !listOpen} />
        {listOpen && (
          <div
            className="absolute bottom-14 right-3 top-12 z-[900] w-64 max-w-[calc(100%-24px)] overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg border bg-card/95 p-2 shadow-lg backdrop-blur-xs"
            data-testid="site-layout-list-panel"
          >
            <LayoutStationList
              stations={stations}
              currentDrawKw={unitLiveDrawKw}
              selectedId={selectedId}
              onSelect={(id) => {
                focusStation(id);
              }}
            />
          </div>
        )}
      </div>
      {liveOcppSiteId != null && liveOcppShown && liveOcppOpen && (
        <LiveOcppWindow
          placementClassName={toolbarSlot ? DESIGNER_WINDOW_CLASS : undefined}
          siteId={liveOcppSiteId}
          focusStation={liveOcppFocus}
          onClose={() => {
            setLiveOcppOpen(false);
          }}
        />
      )}
      {liveOcppSiteId != null && loadShown && loadOpen && (
        <LayoutLoadWindow
          placementClassName={toolbarSlot ? DESIGNER_WINDOW_CLASS : undefined}
          siteId={liveOcppSiteId}
          stations={loadStations}
          roots={hierarchy ?? []}
          focusId={selectedId == null ? null : layoutStationIdOf(selectedId)}
          onClose={() => {
            setLoadOpen(false);
          }}
        />
      )}
      {isFullScreen && fullScreenFooter != null && (
        <div
          className="absolute inset-x-3 bottom-3 z-[950] rounded-lg border bg-card/95 p-2 shadow-lg backdrop-blur-xs"
          data-testid="site-layout-full-screen-footer"
        >
          {fullScreenFooter}
        </div>
      )}
      <p
        className={cn(
          'pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-24px)] rounded-md border bg-card px-2.5 py-1.5 text-xs text-muted-foreground',
          isFullScreen && fullScreenFooter != null && 'hidden',
          designed != null && 'hidden',
        )}
      >
        {replaying
          ? t(touchHints ? 'sites.layoutView.hintReplayTouch' : 'sites.layoutView.hintReplay')
          : viewOnly
            ? t(
                !touchHints
                  ? 'sites.layoutView.hintViewOnly'
                  : fingerScrolls
                    ? 'sites.layoutView.hintPageScrollTouch'
                    : 'sites.layoutView.hintViewOnlyTouch',
              )
            : t(touchHints ? 'sites.layoutView.hintTouch' : 'sites.layoutView.hint')}
      </p>
      {sessionStation != null && popupSession != null && (
        <SessionLayoutPopup
          ref={(el) => {
            overheadRef.current.sessionPopup = el;
          }}
          session={popupSession}
          stationLabel={layoutChargerName(sessionStation, t)}
          stationId={layoutStationIdOf(sessionStation.id)}
          replayedAt={replayedAt}
          onClose={() => {
            setSessionStationId(null);
          }}
        />
      )}
      <ChargerScreenHover
        stageRef={stageRef}
        target={!stationPopups || screenHover?.stationId === selectedId ? null : screenHover}
        stations={stations}
        areaWidth={(stage) => popupAreaWidth(stage, listOpen)}
      />
      {selected != null && stationPopups && (
        <StationLayoutPopup
          ref={(el) => {
            overheadRef.current.popup = el;
          }}
          station={selected}
          currentDrawKw={unitLiveDrawKw(selected.id)}
          allocatedLimitKw={unitOf.has(selected.id) ? undefined : allocatedLimitKw(selected.id)}
          loadStation={powerStations?.find((s) => s.id === layoutStationIdOf(selected.id))}
          terminals={terminals.get(selected.id)}
          replaying={replaying}
          onClose={() => {
            setSelectedId(null);
          }}
        />
      )}
    </div>
  );
}
