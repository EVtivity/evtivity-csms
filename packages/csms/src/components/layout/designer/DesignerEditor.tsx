// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site layout designer: one visual editor. The 3D site scene fills the
// page (`SiteLayout3D` with the designed floor); a CAD style frame floats on it: the toolbar by
// task at the top, the
// Browser at the left, the view cube at the top right, the navigation bar and
// the timeline at the bottom. A site type tile, clicked or dropped
// on the site, draws the site as that type around the same assets
// (`layoutForType`). Every change is one step of the draft's undo history.
// The design loads from and saves to the API; until Save, the changes are kept
// in this browser so a reload keeps them.

import { defaultSignText, type RoadSignFace } from '../regions/road-signs';
import { signTexts } from '../regions/us/site-layout-sign-faces';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Crosshair,
  List,
  LocateFixed,
  PanelLeftOpen,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useMediaQuery } from '@/hooks/use-media-query';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { ErrorState } from '@/components/ui/content-state';
import {
  chargerMountingOf,
  chargerPlacementOf,
  snapTransformerToGrass,
} from '@evtivity/lib/site-layout';
import { wallBoxOffset } from '../site-layout-grid';
import { useStageFullScreen } from '../use-stage-full-screen';
import SiteLayout3D from '../SiteLayout3D';
import type { SceneController } from '../site-layout-scene-types';
import { lotDimensions } from '../regions';
import type { SiteScene } from '../site-layout-scene-types';
import type { LayoutTerminal } from '../layout-terminals';
import type { LayoutInsight, LoadManagementStation } from '../site-layout-data';
import {
  isGeneratedSiteType,
  stationIdOfViewId,
  type DesignFloor,
} from '@evtivity/lib/site-layout-design';
import { nextSnapMode, type SnapMode } from './snap';
import { useHiddenLayers } from './use-hidden-layers';
import {
  THIN_REACH_TOUCH_PX,
  useCanvasEditing,
  type EditNotice,
  type Refusal,
} from './use-canvas-editing';
import { useTwoFingers } from '../use-two-fingers';
import { useDoublePress } from './use-double-press';
import { CanvasOverlay } from './CanvasOverlay';
import { PlanOutline, PlanOverlay } from './PlanOverlay';
import { PdfPagePicker } from './PdfPagePicker';
import { PlanScaleBar } from './PlanScaleBar';
import { PivotMarker } from './PivotMarker';
import { PlanStationLabels } from './PlanStationLabels';
import { SelectionOverlay } from './SelectionOverlay';
import { DesignerHelp } from './DesignerHelp';
import { drawingNotes } from './drawing-notes';
import { elementName } from './save-refusal';
import { CHARGER_SPACE_M, missingAccessibleSpace, type ChargerBoxes } from './selection-ops';
import { acceptDrag } from './accept-drag';
import { PALETTE_DRAG, PaletteStrip } from './PaletteStrip';
import { paletteElement, type PaletteTile } from './palette-defaults';
import type { DesignerSceneApi, ItemFrame } from './scene-api';
import { DesignerRibbon, NotSavedMark, type CameraMode, type DesignerMode } from './DesignerRibbon';
import { ToolButton, ToolCaptions } from './ToolButton';
import { RibbonMenuItem } from './RibbonGroup';
import { DesignerBrowser } from './DesignerBrowser';
import { StylePicker } from './StylePicker';
import { useDesignedScene, useSceneStyles } from './use-designed-scene';
import { useChargerPlateColors } from '../use-station-thumbnail';
import { useBarHeight } from './use-bar-height';
import { DesignerNavBar } from './DesignerNavBar';
import { DesignerTimeline } from './DesignerTimeline';
import { layoutViewStations, stationLayoutKindOf } from '../site-layout-free';
import { holdsOf, homeFloorOf } from './floor-contents';
import { NewStationMarks } from './NewStationMarks';
import { ViewCube } from './ViewCube';
import { stepSummary } from './timeline-steps';
import { type FloorItem } from './edit-ops';
import { SITE_TYPE_DRAG, SiteTypeTiles } from './SiteTypeTiles';
import { FoldedBar, OpenBar, useFoldingBar } from './FoldingBar';
import { SiteLayoutBar, hasLayoutValues } from './SiteLayoutBar';
import { isDesignerSiteType } from '@evtivity/lib/site-layout-design';
import type { DesignerSite } from './designer-site';
import { useDesignDraft, type Redraw } from './use-design-draft';
import { freeMiddle, useFreeArea } from './use-free-area';
import { losesAnything } from './keep-drawn';
import { useDesignerKeys } from './use-designer-keys';
import { useFloorPanels, useLivePreview } from './use-floor-panels';
import { useFloorPlan } from './use-floor-plan';
import { DesignerNotes } from './DesignerNotes';
import { DesignerConfirm, type Confirm } from './DesignerConfirm';
import {
  COMPACT_QUERY,
  COMPACT_TOP,
  COMPACT_UNDER_TOP,
  COMPACT_NOT_SAVED,
  COMPACT_DRAWER,
  COMPACT_BOTTOM,
  COMPACT_ABOVE_NAV,
} from './designer-frame';

/**
 * The live site data the Layout tab shows in View mode: payment terminals,
 * insights, power, load management, the Live OCPP Commands and the day replay.
 */
export interface DesignerLive {
  terminals: ReadonlyMap<string, readonly LayoutTerminal[]>;
  insights: ReadonlyMap<string, readonly LayoutInsight[]>;
  currentDrawKw: (stationId: string) => number | undefined;
  allocatedLimitKw: (stationId: string) => number | null | undefined;
  loadManaged: boolean;
  /** Absent while replaying: no live commands then. */
  liveOcppSiteId?: string | undefined;
  loadStations?: readonly LoadManagementStation[] | undefined;
  /** The load management stations, for the most a charger can draw; not the window with their bars. */
  powerStations?: readonly LoadManagementStation[] | undefined;
  /** A replayed day shows: View mode only. */
  replaying: boolean;
  /** The replayed moment (ISO 8601); absent live. */
  replayedAt?: string | undefined;
  /** Shown at the bottom of the stage while it is full screen (the replay bar). */
  fullScreenFooter?: React.ReactNode;
  onFullScreenChange?: ((fullScreen: boolean) => void) | undefined;
}

/** The designer of one site: it loads and saves the design through the API. */
export interface DesignerEditorProps {
  siteId: string;
  title: string;
  site: DesignerSite;
  /** The user may change the layout: without it the designer only shows it. */
  canEdit?: boolean;
  /** Opens in Edit mode (the Layout tab's Draw Layout), also with live data. */
  startInEdit?: boolean;
  /** The Layout tab's live data, shown in View mode (the designer opens in View mode with it). */
  live?: DesignerLive | undefined;
  /** The stage height classes (default: a full page). */
  stageClassName?: string | undefined;
  /** The browser refused the 3D view: the tab lists the stations instead. */
  onUnavailable?: (() => void) | undefined;
}

const NO_TERMINALS = new Map<string, never[]>();
const NO_FLOORS: readonly DesignFloor[] = [];
const NO_CONTROLLERS: readonly SceneController[] = [];
/** The toolbar's distance from the stage's top edge (12 px) and a gap under it. */
const UNDER_TOOLBAR_PX = 12 + 8;
/** A message stays this long: two sentences to read. */
const NOTICE_MS = 8000;
/** Where the view cube starts, its distance under the toolbar, and its height with the house button. */
const CUBE_TOP_PX = 112;
const CUBE_UNDER_BAR_PX = UNDER_TOOLBAR_PX + 16;
const CUBE_PX = 64 + 48;
/** One zoom step of the navigation bar: the view distance by e^-0.4, about two thirds. */
const ZOOM_STEP = 0.4;

/** The least the view frames round one item: a small thing shows with what stands beside it. */
const ITEM_VIEW_M = 8;
/** What the view frames round a station picked in the Browser: its spaces and the aisle. */
const STATION_VIEW_M = 14;
/** Arrow keys move the selection this far, Shift ten times as far. */
const NUDGE_M = 0.1;
const NUDGE_LARGE_M = 1;
/** R turns the selection by this much, Shift+R by 1 degree. */
const TURN_KEY_DEG = 15;
/** The arrow keys along the site's x (right) and z (toward the viewer in the plan view). */
const NUDGE: Readonly<Record<string, { x: number; z: number }>> = {
  ArrowLeft: { x: -1, z: 0 },
  ArrowRight: { x: 1, z: 0 },
  ArrowUp: { x: 0, z: -1 },
  ArrowDown: { x: 0, z: 1 },
};
/** See-through steps of the plan, cycled by its toolbar button. */
const PLAN_OPACITIES: readonly number[] = [1, 0.7, 0.4];
const noDraw = (): undefined => undefined;
const noLimit = (): null => null;

const DEFAULT_STAGE_CLASS = 'h-[calc(100dvh-8rem)] lg:h-[calc(100dvh-6rem)]';

export function DesignerEditor({
  siteId,
  title,
  site,
  canEdit = false,
  startInEdit = false,
  live,
  stageClassName = DEFAULT_STAGE_CLASS,
  onUnavailable,
}: DesignerEditorProps): React.JSX.Element {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // On the Layout tab (with live data) the designer opens in View mode; a replay shows in View mode only.
  const [chosenMode, setMode] = useState<DesignerMode>(
    canEdit && (live == null || startInEdit) ? 'edit' : 'view',
  );
  // What a change of the floor selects there (a refused item on another floor).
  const selectOnFloor = useRef<string | null>(null);
  const design = useDesignDraft({
    siteId,
    site,
    canEdit,
    notify: setNotice,
    onUnreadable: () => {
      setMode('view');
      editing.select(null);
    },
    onStale: () => {
      setConfirm({ kind: 'stale' });
    },
    onRefused: (floorId, elementId) => {
      const on = draft?.floors.findIndex((f) => f.id === floorId) ?? -1;
      setMode('edit');
      if (on === floorIndex) editing.selectIds([`el:${elementId}`]);
      else if (on >= 0) {
        selectOnFloor.current = `el:${elementId}`;
        setFloorIndex(on);
      }
    },
  });
  const {
    storage,
    siteKey,
    designQuery,
    siteType,
    layout,
    held,
    draft,
    floor,
    floorIndex,
    setFloorIndex,
    fitKey,
    history,
    dirty,
    saving,
    saveError,
    savedStations,
    skipped,
    warning,
    unreadable,
    older,
    commit,
    commitFloor,
    restore,
    travel,
    reopenFromServer,
  } = design;
  const [helpOpen, setHelpOpen] = useState(false);
  const [snapMode, setSnapMode] = useState<SnapMode>('grid');
  const [camera, setCamera] = useState<CameraMode>('orbit');
  const editable = canEdit && !unreadable && live?.replaying !== true;
  const mode: DesignerMode = editable ? chosenMode : 'view';
  const editMode = mode === 'edit';
  const [dropping, setDropping] = useState(false);
  const phone = !useMediaQuery('(min-width: 640px)');
  // The phone layout: phones in both orientations and tablets up to 1023 px.
  const compact = useMediaQuery(COMPACT_QUERY);
  // The item list starts open on a desktop frame, as the user left it; a phone's drawer starts closed.
  const [itemsOpen, setItemsOpen] = useFoldingBar('items', true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const browserOpen = compact ? drawerOpen : itemsOpen;
  const setBrowserOpen = compact ? setDrawerOpen : setItemsOpen;
  // The bottom bars of Edit mode start folded, so the drawing has the room; each stays as
  // the user left it.
  const [siteBarOpen, setSiteBarOpen] = useFoldingBar('site-layout', false);
  const [timelineOpen, setTimelineOpen] = useFoldingBar('history', false);
  // The desktop toolbar takes a second row in a narrow window or a language with long
  // names: the panels under it keep clear of it.
  const [toolbarHeight, toolbarRef] = useBarHeight();
  // The bars at the bottom, one to three rows: what stands over them keeps clear of them.
  const [barsHeight, barsRef] = useBarHeight();
  const overBars = compact ? undefined : { bottom: barsHeight + 24 };
  /** The left corner over the bars, beside the open item list and not under it. */
  const besideList = compact
    ? COMPACT_ABOVE_NAV
    : browserOpen
      ? 'left-76 pointer-coarse:left-88'
      : 'left-3';
  const underToolbar = (topPx: number, morePx = 0) =>
    compact ? undefined : { top: Math.max(topPx, toolbarHeight + UNDER_TOOLBAR_PX + morePx) };
  // The phone layout's More Tools and History sheets.
  const [moreOpen, setMoreOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showGaps, setShowGaps] = useState(true);
  const [showWarnings, setShowWarnings] = useState(true);
  const [boxTool, setBoxTool] = useState(false);
  const [drag, setDrag] = useState<'orbit' | 'pan'>('orbit');
  // The toolbar slot the scene's station list and keyboard buttons render into.
  const [stageTools, setStageTools] = useState<HTMLDivElement | null>(null);
  const [hidden, setLayer] = useHiddenLayers(siteKey);
  const sceneRef = useRef<SiteScene | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  // Full screen holds the whole designer: the scene with its toolbars.
  const fullScreen = useStageFullScreen(stageRef);
  const isFullScreen = fullScreen.mode !== 'off';
  const onFullScreenChangeRef = useRef(live?.onFullScreenChange);
  useEffect(() => {
    onFullScreenChangeRef.current = live?.onFullScreenChange;
  });
  useEffect(() => {
    onFullScreenChangeRef.current?.(isFullScreen);
  }, [isFullScreen]);
  const [api, setApi] = useState<DesignerSceneApi | null>(null);
  // While true, the next click on the ground sets the orbit center (Set Pivot).
  const [pivotPicking, setPivotPicking] = useState(false);
  const dragTile = useRef<PaletteTile | null>(null);

  useEffect(() => {
    if (notice == null) return undefined;
    const timer = window.setTimeout(() => {
      setNotice(null);
    }, NOTICE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice]);

  // The real dimensions of the site's region: what new stalls and the transformer snap measure with.
  const siteDims = useMemo(() => lotDimensions(site.region), [site.region]);
  // The stations' and Local Controllers' styles, and the one whose picker is open.
  const plateColors = useChargerPlateColors();
  const { styles, sceneControllers } = useSceneStyles(site, layout, draft, t);
  const [styling, setStyling] = useState<{ kind: 'station' | 'controller'; id: string } | null>(
    null,
  );
  const picker = styling != null ? styles.pickerOf(styling.kind, styling.id) : null;

  const { defaultPanels, onPanels, panelPoints, editFloor, commitEdited } = useFloorPanels(
    floor,
    commitFloor,
  );

  const canvasMiddle = () => {
    const stage = stageRef.current;
    return stage == null ? null : freeMiddle(stage);
  };
  const {
    plan,
    planShown,
    planLost,
    pdfPick,
    setPlanPreview,
    importPlan,
    pickPdfPage,
    closePdf,
    updatePlan,
  } = useFloorPlan({
    siteId,
    storage,
    api,
    floor,
    changeFloor: design.changeFloor,
    canvasMiddle,
    notify: setNotice,
  });

  // What each charger takes on the ground: a wall box hangs on the facade, off its spot's point.
  const chargerBoxes = useMemo((): ChargerBoxes => {
    const wall =
      layout.settings.siteType === 'office_retail' && chargerMountingOf(layout.settings) === 'wall';
    return new Map(
      layoutViewStations(layout.stations, layout.settings).map((s) => {
        const dc = s.chargingKind === 'dc';
        return [
          s.id,
          {
            sizeM: CHARGER_SPACE_M[dc ? 'dc' : 'ac'],
            offsetZ: wall && !dc && !layout.freeStations ? wallBoxOffset() : 0,
          },
        ];
      }),
    );
  }, [layout]);

  const signSet = site.roadSigns ?? site.region;
  const standardSign = useCallback(
    (face: RoadSignFace) => defaultSignText(face, signSet, signTexts(t)),
    [signSet, t],
  );
  const editing = useCanvasEditing({
    siteType,
    chargers: chargerBoxes,
    api,
    floor: editFloor,
    snapMode,
    labelText: t('layoutDesigner.kinds.label'),
    wallSignText: t('layoutDesigner.wallSignText'),
    standardSign,
    dims: siteDims,
    boxSelect: camera === 'plan',
    boxTool,
    panDrag: drag === 'pan' && camera !== 'plan',
    ...(layout.freeStations
      ? {}
      : {
          placeTransformer: (p: { x: number; z: number }) =>
            snapTransformerToGrass(p.x, p.z, layout.ground ?? layout.settings, siteDims),
        }),
    commitFloor: commitEdited,
    notify: (n: EditNotice) => {
      setNotice(t(`layoutDesigner.notice.${n}`));
    },
    canvasMiddle,
  });
  const { select } = editing;
  const lookAt = (frame: ItemFrame | null) => {
    if (frame != null) api?.focusOn({ ...frame, sizeM: Math.max(frame.sizeM, ITEM_VIEW_M) });
  };
  // A double click or double tap on an item frames it.
  // Two fingers on the drawing move the view, whatever the first one began.
  const fingers = useTwoFingers();
  const doublePress = useDoublePress((at, touch) => {
    const id = editing.itemAt(at, touch ? THIN_REACH_TOUCH_PX : undefined);
    const frame = id == null ? null : editing.frameOf(id);
    lookAt(frame);
  });
  const refusedText = (refused: Refusal | null) =>
    refused == null ? null : t(`layoutDesigner.notice.${refused}`);

  const { shownFloor, scenePanelPoints } = useLivePreview(floor, editing.preview, panelPoints);
  useEffect(() => {
    select(selectOnFloor.current);
    selectOnFloor.current = null;
  }, [floorIndex, siteType, select]);

  /** Asks before a redraw: a new site type and Regenerate always, a layout value when something goes. */
  const askRedraw = (redraw: Redraw) => {
    const next = design.redrawn(redraw);
    if (next == null) return;
    if (redraw.kind === 'value' && !losesAnything(next.lost)) {
      design.applyRedraw(redraw);
      return;
    }
    setConfirm({ kind: 'redraw', redraw, lost: next.lost });
  };

  const addFloor = () => {
    if (draft == null) return;
    const level = Math.max(...draft.floors.map((f) => f.level)) + 1;
    const id = `level-${String(level)}`;
    commit({
      ...draft,
      floors: [
        ...draft.floors,
        {
          id,
          name: t('layoutDesigner.levelName', { level }),
          level,
          facingDeg: floor?.facingDeg ?? 0,
          elements: [],
          equipment: [],
          evseSpaces: [],
          plan: null,
        },
      ],
    });
    setFloorIndex(draft.floors.length);
  };

  // The 2D plan view: the same canvas drawn straight down, true to scale, with
  // standing equipment as outlined footprints. A new scene takes the mode too.
  useEffect(() => {
    if (api == null) return;
    const plan2d = camera === 'plan';
    sceneRef.current?.setPlanView(plan2d);
    api.setPlanSymbols(plan2d);
  }, [api, camera]);

  const setCameraMode = (mode: CameraMode) => {
    if (mode === camera) return;
    setCamera(mode);
    if (mode === 'orbit') {
      // The orbit lock comes off before the fit, so the fit can tilt the view again.
      sceneRef.current?.setPlanView(false);
      sceneRef.current?.fit();
    }
  };

  const {
    settings: sceneSettings,
    stations: sceneStations,
    stationPoses,
    home: homeFloor,
    designed,
  } = useDesignedScene(layout, shownFloor, draft?.floors ?? NO_FLOORS, hidden);

  useDesignerKeys(editMode, (e) => {
    const key = e.key.toLowerCase();
    const mod = e.metaKey || e.ctrlKey;
    const has = editing.selection.length > 0;
    const nudge = NUDGE[e.key];
    if (mod && key === 'z') {
      restore(e.shiftKey ? 'redo' : 'undo');
    } else if (mod && key === 'y') {
      restore('redo');
    } else if (mod && key === 'd' && has) {
      editing.duplicateSelected();
    } else if (!mod && !e.altKey && key === 'g') {
      setSnapMode((m) => nextSnapMode(m));
    } else if (has && !mod && nudge != null) {
      const step = e.shiftKey ? NUDGE_LARGE_M : NUDGE_M;
      editing.nudgeSelected(nudge.x * step, nudge.z * step);
    } else if (has && !mod && !e.altKey && key === 'r') {
      editing.turnSelected(e.shiftKey ? 1 : TURN_KEY_DEG);
    } else if (has && (key === 'delete' || key === 'backspace')) {
      editing.deleteSelected();
    } else {
      return key === 'escape' && editing.cancel();
    }
    return true;
  });

  /** Zooms by `zoomSteps` (positive comes closer). */
  const zoomBy = (zoomSteps: number) => {
    sceneRef.current?.nudgeCamera({
      forward: 0,
      right: 0,
      yaw: 0,
      pitch: 0,
      zoom: zoomSteps * ZOOM_STEP,
    });
  };

  // The live data shows in View mode only; Edit mode draws the plain models.
  const shownLive = editMode ? undefined : live;

  // A generated site type has layout values to set (spots, rows, bays) in Edit mode.
  const siteBar = editMode && isGeneratedSiteType(siteType) && hasLayoutValues(siteType);

  // Fit to View and a look at an item use what the panels leave free.
  const { measure: measureFree } = useFreeArea(
    stageRef,
    sceneRef,
    [
      compact,
      editMode,
      browserOpen,
      siteBar && siteBarOpen,
      timelineOpen,
      isFullScreen,
      floor?.id,
    ].join(),
  );
  const onScene = useCallback(
    (scene: SiteScene | null) => {
      sceneRef.current = scene;
      if (scene != null) {
        measureFree();
        scene.fit();
      }
      setApi(scene?.designer ?? null);
    },
    [measureFree],
  );

  const report = [
    ...drawingNotes(layout.report, site.stations, t),
    ...(skipped.length > 0
      ? [t('layoutDesigner.notice.itemsUnreadable', { count: skipped.length })]
      : []),
  ];

  // The element palette in the Create menu: a tile placed or dragged out closes the menu.
  const palette = (close: () => void): React.JSX.Element => (
    <PaletteStrip
      siteId={siteId}
      compact={compact}
      onDragTile={(tile) => {
        dragTile.current = tile;
        if (tile == null) {
          editing.ghostAt(null, null);
          close();
        }
      }}
      onPlace={(tile) => {
        editing.place(tile, null);
        close();
      }}
      thumbnail={
        api == null
          ? null
          : (tile) =>
              api.thumbnail(
                paletteElement(tile, { x: 0, z: 0 }, 'thumbnail', t('layoutDesigner.kinds.label')),
                tile.key,
              )
      }
    />
  );

  // The steps of this session for the timeline, oldest first.
  const steps = useMemo(
    () =>
      [...history.past, ...history.future].flatMap((step) => {
        const before = step.inverse['draft'];
        const after = step.patch['draft'];
        return before != null && after != null ? [stepSummary(before, after)] : [];
      }),
    [history],
  );

  // A left drag orbits or pans, on every new scene too.
  useEffect(() => {
    if (api != null) sceneRef.current?.setLeftDrag(drag);
  }, [api, drag]);

  /** The name of an item in the Browser. */
  const nameOf = (id: string, item: FloorItem): string => {
    if (item.type === 'element') {
      return elementName(item.element, t);
    }
    const q = item.equipment;
    switch (q.kind) {
      case 'station':
        return layout.stations.find((st) => st.id === q.refId)?.stationId ?? q.refId;
      case 'transformer':
        return site.equipment.transformers.find((x) => x.id === q.refId)?.name ?? id;
      case 'battery':
      case 'solar_canopy':
        return site.equipment.energyAssets.find((x) => x.id === q.refId)?.name ?? id;
      case 'panel':
        return defaultPanels.find((p) => p.id === q.refId)?.name ?? id;
    }
  };

  // Chargers the saved layout does not hold yet: marked, and worth a save by themselves.
  const newStations = useMemo(
    () =>
      new Set(
        savedStations == null
          ? []
          : site.stations.filter((s) => !savedStations.has(s.id)).map((s) => s.id),
      ),
    [savedStations, site.stations],
  );
  const newChargers = (floor?.equipment ?? []).flatMap((q) =>
    q.kind === 'station' && newStations.has(stationIdOfViewId(q.refId)) ? [q.refId] : [],
  );

  // What each station takes of the spots, for the counts of the site type.
  const stationKinds = useMemo(() => site.stations.map(stationLayoutKindOf), [site.stations]);

  // The site's chargers on every floor, for the Browser's station list.
  const listed = useMemo(
    () => layoutViewStations(layout.stations, layout.settings),
    [layout.stations, layout.settings],
  );
  // A station picked in the Browser: View mode turns to it and opens its popup.
  const [focusRequest, setFocusRequest] = useState<{ id: string; n: number; sizeM: number } | null>(
    null,
  );
  const showStation = (id: string) => {
    if (draft == null || floor == null) return;
    const on = draft.floors.findIndex((f) => holdsOf(draft.floors, f)('station', id));
    if (on >= 0 && on !== floorIndex) setFloorIndex(on);
    // The phone's drawer covers the view it turns.
    if (compact) setBrowserOpen(false);
    if (!editMode) {
      setFocusRequest((prev) => ({ id, n: (prev?.n ?? 0) + 1, sizeM: STATION_VIEW_M }));
      return;
    }
    // Edit mode selects it with its spaces and looks at it.
    const at = draft.floors[on]?.equipment.find(
      (q) => q.kind === 'station' && (q.refId === id || q.refId === stationIdOfViewId(id)),
    );
    if (at == null) return;
    api?.focusOn({ ids: [`eq:${at.id}`], at: at.at, sizeM: STATION_VIEW_M });
    if (on === floorIndex) editing.selectIds([`eq:${at.id}`]);
  };

  /** A Local Controller picked in the Browser: it stands on the floor of the power equipment. */
  const showController = (id: string) => {
    if (draft == null) return;
    const home = homeFloorOf(draft.floors);
    const on = home == null ? -1 : draft.floors.indexOf(home);
    if (on >= 0 && on !== floorIndex) setFloorIndex(on);
    if (compact) setBrowserOpen(false);
    setFocusRequest((prev) => ({ id, n: (prev?.n ?? 0) + 1, sizeM: STATION_VIEW_M }));
  };

  const status =
    warning != null || report.length > 0 ? (
      <Tooltip
        side="bottom"
        content={[
          ...(warning != null ? [t('layoutDesigner.notice.draftUnreadable')] : []),
          ...report,
        ].join(' · ')}
      >
        <span
          className="inline-flex text-warning-text"
          role="img"
          aria-label={t('layoutDesigner.notice.report', { count: report.length })}
        >
          <AlertTriangle className="h-4 w-4" />
        </span>
      </Tooltip>
    ) : null;

  const stylePicker =
    draft != null && styling != null && picker != null ? (
      <StylePicker
        sheet={compact}
        title={t(
          styling.kind === 'station'
            ? 'layoutDesigner.stylePicker.title'
            : 'layoutDesigner.stylePicker.controllerTitle',
        )}
        name={picker.name}
        hint={picker.hint}
        options={picker.options}
        current={picker.current}
        plateColor={plateColors[picker.plate]}
        onPick={(key) => {
          if (key === picker.current) return;
          commit(styles.withStyle(draft, styling.kind, styling.id, key));
        }}
        onClose={() => {
          setStyling(null);
        }}
      />
    ) : null;

  return (
    <div
      ref={stageRef}
      role="group"
      aria-label={title}
      data-designer-stage
      className={cn(
        // Its own layers: the labels and windows of the stage stay under the dialogs of the page.
        'relative isolate overflow-hidden rounded-lg border bg-muted',
        stageClassName,
        // A landscape phone is about 375 px high: the phone layout fits from 320 px.
        compact ? 'min-h-[320px]' : 'min-h-[480px]',
        fullScreen.mode === 'overlay' &&
          'fixed inset-0 z-[1000] h-dvh w-screen rounded-none border-0',
        fullScreen.mode === 'native' && 'h-dvh rounded-none border-0',
      )}
      onDoubleClick={doublePress.onDoubleClick}
      {...(editMode ? editing.containerHandlers : {})}
      {...fingers.follow}
      onPointerUp={(e) => {
        if (editMode) editing.containerHandlers.onPointerUp(e);
        doublePress.onPointerUp(e);
      }}
      onPointerDownCapture={(e) => {
        // While Set Pivot is on, a press on the scene (not on the bars and panels over it) sets the pivot.
        if (pivotPicking && (e.target as HTMLElement).closest('[data-designer-ui]') == null) {
          e.stopPropagation();
          e.preventDefault();
          const p = api?.groundAt(e);
          setPivotPicking(false);
          if (p != null) sceneRef.current?.setPivot(p);
          return;
        }
        doublePress.onPointerDown(e);
        if (fingers.onPointerDown(e)) return;
        if (editMode) editing.containerHandlers.onPointerDownCapture(e);
      }}
      // The browser asks again at each element the pointer enters (a label, a handle, a panel):
      // without an answer there, a drop right after it does nothing.
      onDragEnter={acceptDrag}
      onDragOver={(e) => {
        acceptDrag(e);
        if (e.dataTransfer.types.includes('Files')) return;
        if (e.dataTransfer.types.includes(PALETTE_DRAG)) editing.ghostAt(dragTile.current, e);
        else if (e.dataTransfer.types.includes(SITE_TYPE_DRAG)) setDropping(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDropping(false);
        editing.ghostAt(null, null);
      }}
      onDrop={(e) => {
        setDropping(false);
        // View mode changes nothing: a dropped file or tile is ignored.
        if (!editMode) return;
        const file = e.dataTransfer.files[0];
        if (file != null) {
          e.preventDefault();
          void importPlan(file, api?.groundAt(e) ?? null);
          return;
        }
        if (e.dataTransfer.types.includes(PALETTE_DRAG)) {
          e.preventDefault();
          const tile = dragTile.current;
          dragTile.current = null;
          if (tile != null) editing.place(tile, e);
          return;
        }
        const type = e.dataTransfer.getData(SITE_TYPE_DRAG);
        if (!isDesignerSiteType(type)) return;
        e.preventDefault();
        if (type !== siteType) askRedraw({ kind: 'type', type });
      }}
    >
      {draft == null || floor == null ? (
        designQuery.isLoadingError ? (
          <ErrorState
            onRetry={() => {
              void designQuery.refetch();
            }}
          />
        ) : (
          <p className="p-4 text-sm text-muted-foreground">{t('layoutDesigner.loading')}</p>
        )
      ) : (
        <>
          <SiteLayout3D
            key={`${draft.siteKey}:${siteType}:${floor.id}`}
            stations={sceneStations}
            settings={sceneSettings}
            hierarchy={homeFloor ? site.hierarchy : null}
            logoUrl={site.logoUrl}
            region={site.region}
            roadSigns={site.roadSigns}
            california={site.california}
            fitKey={fitKey}
            stageClassName="h-full"
            viewOnly
            doubleClickFocus={false}
            {...(shownLive != null
              ? {
                  terminals: shownLive.terminals,
                  insights: shownLive.insights,
                  equipment: site.equipment,
                  loadManaged: shownLive.loadManaged,
                  currentDrawKw: shownLive.currentDrawKw,
                  allocatedLimitKw: shownLive.allocatedLimitKw,
                  liveOcppSiteId: shownLive.liveOcppSiteId,
                  loadStations: shownLive.loadStations,
                  powerStations: shownLive.powerStations,
                  replaying: shownLive.replaying,
                  replayedAt: shownLive.replayedAt,
                }
              : {
                  terminals: NO_TERMINALS,
                  // The load management runs show wherever the site has its tree, so a moved
                  // transformer or panel shows its links following it.
                  loadManaged: homeFloor && site.hierarchy != null,
                  currentDrawKw: noDraw,
                  allocatedLimitKw: noLimit,
                })}
            onUnavailable={() => {
              if (onUnavailable != null) onUnavailable();
              else setNotice(t('layoutDesigner.notice.noWebgl'));
            }}
            designed={designed}
            stationPoses={stationPoses}
            accessibleHolders={held?.accessible}
            groundSettings={layout.ground}
            focusRequest={focusRequest}
            chargerStyles={styles.chargerStyles}
            controllers={homeFloor ? sceneControllers : NO_CONTROLLERS}
            stationPopups={!editMode}
            stationMarkers={!editMode}
            panelPoints={scenePanelPoints}
            onPanels={onPanels}
            stageButtonsTarget={stageTools}
            renderStageButton={(own) => {
              // The one station list of the stage is the Browser's: Stations opens it.
              // View mode's menu has its own Stations button.
              if (own.key === 'list' && !compact && !editMode) return null;
              const b =
                own.key === 'list'
                  ? {
                      ...own,
                      label: t(
                        browserOpen ? 'layoutDesigner.browser.close' : 'sites.layoutView.showList',
                      ),
                      icon: List,
                      pressed: browserOpen,
                      onClick: () => {
                        setBrowserOpen(!browserOpen);
                      },
                    }
                  : own;
              return compact ? (
                // A row of the More Tools sheet's View section, which closes the sheet.
                <RibbonMenuItem
                  key={b.key}
                  icon={b.icon}
                  label={t(`layoutDesigner.ribbon.short.${b.key}`)}
                  pressed={b.pressed}
                  onClick={() => {
                    b.onClick();
                    setMoreOpen(false);
                  }}
                />
              ) : (
                <ToolCaptions.Provider key={b.key} value>
                  <ToolButton
                    label={b.label}
                    caption={t(`layoutDesigner.ribbon.short.${b.key}`)}
                    icon={b.icon}
                    pressed={b.pressed}
                    onClick={b.onClick}
                  />
                </ToolCaptions.Provider>
              );
            }}
            fullScreenButton={false}
            liveButtonsTop={
              compact
                ? undefined
                : Math.max(CUBE_TOP_PX, toolbarHeight + CUBE_UNDER_BAR_PX) + CUBE_PX
            }
            onScene={onScene}
          />
          {planLost && api != null && plan?.calibration != null && (
            <PlanOutline api={api} plan={plan} calibration={plan.calibration} />
          )}
          {camera === 'plan' && api != null && (
            <>
              <PlanStationLabels scene={sceneRef.current} stations={sceneStations} />
              {/* Before the overlays: a measurement and a handle over the scale bar stay in sight. */}
              <div className={cn('pointer-events-none absolute', besideList)} style={overBars}>
                <PlanScaleBar api={api} />
              </div>
            </>
          )}
          {editMode && plan?.calibration != null && !plan.locked && planShown && (
            <PlanOverlay
              api={api}
              plan={plan}
              calibration={plan.calibration}
              snapTurns={snapMode === 'grid' || snapMode === 'angles'}
              onPreview={setPlanPreview}
              onCommit={(calibration) => {
                updatePlan({ calibration });
              }}
            />
          )}
          {editMode && (
            <CanvasOverlay
              api={api}
              shape={editing.overlay}
              onHandleDown={editing.onHandleDown}
              onMeasure={editing.onMeasure}
              onText={editing.onText}
              onTextDown={editing.onTextDown}
            />
          )}
          {/* The orbit center: Edit mode has the tools that move it. */}
          {editMode && camera !== 'plan' && api != null && <PivotMarker scene={sceneRef.current} />}
          {api != null && <NewStationMarks scene={sceneRef.current} ids={newChargers} />}
          {editMode && (
            <SelectionOverlay
              api={api}
              own={editing.overlay}
              view={editing.view}
              box={editing.box}
              count={editing.selection.length}
              ids={editing.selection}
              grouped={editing.grouped}
              pinned={editing.pinnedAll}
              onGroup={editing.groupSelected}
              onUngroup={editing.ungroupSelected}
              onPin={editing.pinSelected}
              onGap={editing.onGap}
              showGaps={showGaps}
              showWarnings={showWarnings}
              handles={editing.selectionHandles}
              onHandleDown={editing.onSelectionHandleDown}
              onDuplicate={editing.duplicateSelected}
              onTurn={() => {
                editing.turnSelected(90);
              }}
              onMirror={editing.mirrorSelected}
              onDelete={editing.deleteSelected}
              refusals={editing.refusals}
              siteId={siteId}
              look={
                editing.hasSurface
                  ? { value: editing.surfaceLook, onChange: editing.setSurfaceLook }
                  : undefined
              }
            />
          )}
          <div
            className={cn(
              'pointer-events-none absolute flex',
              compact ? COMPACT_TOP : 'inset-x-3 top-3',
              // Over the Browser drawer and the scene's panels.
              compact && 'z-20',
            )}
          >
            <div ref={toolbarRef} data-designer-ui data-stage-edge="top" className="w-full">
              <DesignerRibbon
                compact={compact}
                captions={!phone}
                browserOpen={browserOpen}
                onBrowser={() => {
                  setBrowserOpen(!browserOpen);
                }}
                historyOpen={historyOpen}
                onHistory={() => {
                  setHistoryOpen((o) => !o);
                }}
                moreOpen={moreOpen}
                onMore={setMoreOpen}
                viewTools={(close) => (
                  <>
                    <RibbonMenuItem
                      icon={ZoomIn}
                      label={t('layoutDesigner.nav.zoomIn')}
                      onClick={() => {
                        zoomBy(1);
                      }}
                    />
                    <RibbonMenuItem
                      icon={ZoomOut}
                      label={t('layoutDesigner.nav.zoomOut')}
                      onClick={() => {
                        zoomBy(-1);
                      }}
                    />
                    {editMode && (
                      <>
                        <RibbonMenuItem
                          icon={Crosshair}
                          label={t('layoutDesigner.nav.setPivot')}
                          disabled={camera === 'plan'}
                          pressed={pivotPicking}
                          onClick={() => {
                            setPivotPicking((on) => !on);
                            close();
                          }}
                        />
                        <RibbonMenuItem
                          icon={LocateFixed}
                          label={t('layoutDesigner.nav.centerPivot')}
                          disabled={camera === 'plan'}
                          onClick={() => {
                            setPivotPicking(false);
                            sceneRef.current?.setPivot(null);
                            close();
                          }}
                        />
                      </>
                    )}
                  </>
                )}
                mode={mode}
                onMode={(next) => {
                  setMode(next);
                  if (next === 'view') {
                    editing.select(null);
                    // What only Edit mode can turn off goes with it.
                    setPivotPicking(false);
                    if (!compact) setHelpOpen(false);
                  }
                }}
                status={status}
                canUndo={history.past.length > 0}
                canRedo={history.future.length > 0}
                onUndo={() => {
                  restore('undo');
                }}
                onRedo={() => {
                  restore('redo');
                }}
                canEdit={editable}
                saving={saving}
                dirty={dirty}
                canSave={dirty || newStations.size > 0}
                {...(editable
                  ? {
                      onSave: () => {
                        void design.save(styles.forSave);
                      },
                    }
                  : {})}
                onExport={design.exportFile}
                onImport={(file) => {
                  void design.importFile(file);
                }}
                onReset={() => {
                  setConfirm({ kind: 'reset' });
                }}
                onRegenerate={() => {
                  askRedraw({ kind: 'regenerate' });
                }}
                siteTypes={(close) => (
                  <SiteTypeTiles
                    grid
                    fit={compact}
                    current={siteType}
                    onPick={(type) => {
                      close();
                      askRedraw({ kind: 'type', type });
                    }}
                  />
                )}
                palette={palette}
                selection={{
                  count: editing.selection.length,
                  grouped: editing.grouped,
                  pinned: editing.pinnedAll,
                  copyRefused: refusedText(editing.refusals.copy),
                  removeRefused: refusedText(editing.refusals.remove),
                  turnRefused: refusedText(editing.refusals.turn),
                }}
                onTurn={() => {
                  editing.turnSelected(90);
                }}
                onMirror={editing.mirrorSelected}
                onDuplicate={editing.duplicateSelected}
                onDelete={editing.deleteSelected}
                onGroup={editing.groupSelected}
                onUngroup={editing.ungroupSelected}
                onPin={editing.pinSelected}
                plan={plan == null ? null : { opacity: plan.opacity, locked: plan.locked }}
                onPlanFile={(file) => {
                  void importPlan(file, null);
                }}
                onPlanOpacity={() => {
                  if (plan == null) return;
                  const i = PLAN_OPACITIES.findIndex((o) => Math.abs(o - plan.opacity) < 0.01);
                  updatePlan({ opacity: PLAN_OPACITIES[(i + 1) % PLAN_OPACITIES.length] ?? 1 });
                }}
                onPlanLock={() => {
                  if (plan != null) updatePlan({ locked: !plan.locked });
                }}
                onPlanRemove={() => {
                  commitFloor({ ...floor, plan: null });
                }}
                showGaps={showGaps}
                onShowGaps={setShowGaps}
                showWarnings={showWarnings}
                onShowWarnings={setShowWarnings}
                boxTool={boxTool}
                onBoxTool={setBoxTool}
                onSelectAll={editing.selectAll}
                onClearSelection={() => {
                  editing.select(null);
                }}
                helpOpen={helpOpen}
                onHelp={() => {
                  setHelpOpen((o) => !o);
                }}
                stageTools={setStageTools}
                fullScreen={isFullScreen}
                onFullScreen={() => {
                  if (isFullScreen) fullScreen.exit();
                  else fullScreen.enter();
                }}
              />
            </div>
          </div>
          <div
            className={cn(
              'pointer-events-none absolute flex max-w-[calc(100%-1.5rem)] flex-col items-end gap-2',
              compact
                ? cn(
                    COMPACT_UNDER_TOP,
                    'bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4rem)]',
                  )
                : cn('right-3', helpOpen && 'bottom-3'),
              // Help lies over the bars and the live buttons it reaches.
              helpOpen && 'z-20',
            )}
            // A turned cube reaches past its box.
            style={underToolbar(CUBE_TOP_PX, CUBE_UNDER_BAR_PX - UNDER_TOOLBAR_PX)}
          >
            <ViewCube
              size={compact ? 48 : 64}
              scene={api == null ? null : sceneRef.current}
              plan={camera === 'plan'}
              onOrbit={(azimuth, polar) => {
                if (camera === 'plan') setCameraMode('orbit');
                sceneRef.current?.setOrbit(azimuth, polar);
              }}
              onHome={() => {
                sceneRef.current?.fit();
              }}
            />
            {helpOpen && (
              <div className="pointer-events-auto min-h-0 max-w-full overflow-y-auto">
                <DesignerHelp
                  compact={compact}
                  onClose={() => {
                    setHelpOpen(false);
                  }}
                />
              </div>
            )}
          </div>
          <div
            className={cn(
              'pointer-events-none absolute flex flex-col items-start',
              compact
                ? // The drawer over the canvas, below the top bar, over the navigation bar.
                  `${COMPACT_DRAWER} z-10`
                : 'left-3',
            )}
            style={{ ...underToolbar(96), ...overBars }}
            {...(browserOpen && !compact ? { 'data-stage-edge': 'left' } : {})}
          >
            {browserOpen ? (
              <DesignerBrowser
                drawer={compact}
                title={title}
                floors={draft.floors}
                current={floorIndex}
                onShowFloor={setFloorIndex}
                onAddFloor={addFloor}
                onRenameFloor={(i, name) => {
                  commit({
                    ...draft,
                    floors: draft.floors.map((f, k) => (k === i ? { ...f, name } : f)),
                  });
                }}
                onSwapFloors={(a, b) => {
                  const la = draft.floors[a]?.level;
                  const lb = draft.floors[b]?.level;
                  if (la == null || lb == null) return;
                  commit({
                    ...draft,
                    floors: draft.floors.map((f, k) =>
                      k === a ? { ...f, level: lb } : k === b ? { ...f, level: la } : f,
                    ),
                  });
                }}
                onRemoveFloor={(i) => {
                  setConfirm({ kind: 'deleteFloor', index: i });
                }}
                floor={editFloor ?? floor}
                hidden={hidden}
                onLayer={setLayer}
                plan={plan == null ? null : { locked: plan.locked }}
                onPlanLock={() => {
                  if (plan != null) updatePlan({ locked: !plan.locked });
                }}
                onPlanRemove={() => {
                  commitFloor({ ...floor, plan: null });
                }}
                selection={editing.selection}
                onSelect={(ids) => {
                  if (editMode) editing.selectIds(ids);
                }}
                onLookAt={(id) => {
                  lookAt(editing.frameOf(id));
                }}
                onPin={(id, on) => {
                  editing.pinIds([id], on);
                }}
                nameOf={nameOf}
                onClose={() => {
                  setBrowserOpen(false);
                }}
                stations={listed}
                stationStyles={styles.stations}
                // The states of the list are live in Edit mode too, so its power is.
                currentDrawKw={live?.currentDrawKw ?? noDraw}
                onStation={showStation}
                newStations={newStations}
                controllers={styles.controllers}
                onController={showController}
                styling={styling?.id ?? null}
                readOnly={!editMode}
                onStyle={(kind, id) => {
                  setStyling((prev) => (prev?.id === id ? null : { kind, id }));
                  // The phone's picker sheet shows the pick on the canvas, so the drawer closes.
                  if (compact) setBrowserOpen(false);
                }}
              />
            ) : compact ? null : (
              <Button
                type="button"
                variant="outline"
                data-designer-ui
                className="pointer-events-auto bg-card/95 shadow-md"
                onClick={() => {
                  setBrowserOpen(true);
                }}
              >
                <PanelLeftOpen className="h-4 w-4" />
                {t('layoutDesigner.browser.label')}
              </Button>
            )}
          </div>
          {compact && editMode && stylePicker}
          {!compact && editMode && browserOpen && stylePicker != null && (
            <div
              className="pointer-events-none absolute left-72 pointer-coarse:left-88 flex flex-col items-start"
              style={{ ...underToolbar(96), ...overBars }}
            >
              {stylePicker}
            </div>
          )}
          <div
            className={cn(
              'pointer-events-none absolute flex flex-col items-start gap-2',
              besideList,
              // Room for the scale bar, which lies under the measurements.
              camera === 'plan' && 'pb-11',
            )}
            style={overBars}
          >
            <DesignerNotes
              noAccessible={editMode && showWarnings && missingAccessibleSpace(floor, siteType)}
              notSaved={dirty && !editMode}
              unreadable={unreadable}
              saveError={saveError}
              notice={notice}
              older={
                older != null && editable
                  ? {
                      onOpen: () => {
                        if (dirty) setConfirm({ kind: 'older' });
                        else design.openOlder();
                      },
                      onDelete: design.deleteOlder,
                    }
                  : null
              }
            />
          </div>
          <div
            className={cn(
              'pointer-events-none absolute flex flex-col items-center gap-2',
              compact ? COMPACT_BOTTOM : 'inset-x-3 bottom-3',
            )}
            ref={barsRef}
            data-stage-edge="bottom"
          >
            {!editMode && isFullScreen && live?.fullScreenFooter != null && (
              <div
                data-designer-ui
                data-testid="site-layout-full-screen-footer"
                className="pointer-events-auto w-full rounded-lg border bg-card/95 p-2 shadow-lg backdrop-blur-xs"
              >
                {live.fullScreenFooter}
              </div>
            )}
            {siteBar && siteBarOpen && (
              <OpenBar
                name={t('layoutDesigner.siteLayout.label')}
                onFold={() => {
                  setSiteBarOpen(false);
                }}
              >
                <SiteLayoutBar
                  siteType={siteType}
                  settings={layout.ground ?? layout.settings}
                  stations={stationKinds}
                  onChange={(change) => {
                    askRedraw({ kind: 'value', change });
                  }}
                />
              </OpenBar>
            )}
            {/* A folded bar is a small button in the row of the navigation bar. */}
            <div className="flex max-w-full flex-wrap items-end justify-center gap-2">
              {siteBar && !siteBarOpen && (
                <FoldedBar
                  name={t('layoutDesigner.siteLayout.label')}
                  onOpen={() => {
                    setSiteBarOpen(true);
                  }}
                />
              )}
              <DesignerNavBar
                edit={editMode}
                compact={compact}
                names={!phone}
                drag={drag}
                onDrag={setDrag}
                onZoom={zoomBy}
                onFit={() => {
                  sceneRef.current?.fit();
                }}
                onLookAt={() => {
                  lookAt(editing.frameOfSelection());
                }}
                canLookAt={editing.selection.length > 0}
                camera={camera}
                onCamera={setCameraMode}
                snapMode={snapMode}
                onNextSnap={() => {
                  setSnapMode((m) => nextSnapMode(m));
                }}
                pivotPicking={pivotPicking}
                onSetPivot={() => {
                  setPivotPicking((on) => !on);
                }}
                onCenterPivot={() => {
                  setPivotPicking(false);
                  sceneRef.current?.setPivot(null);
                }}
              />
              {editMode && !compact && !timelineOpen && (
                <FoldedBar
                  name={t('layoutDesigner.ribbon.history')}
                  onOpen={() => {
                    setTimelineOpen(true);
                  }}
                />
              )}
            </div>
            {editMode && !compact && timelineOpen && (
              <OpenBar
                name={t('layoutDesigner.ribbon.history')}
                onFold={() => {
                  setTimelineOpen(false);
                }}
              >
                <DesignerTimeline
                  steps={steps}
                  done={history.past.length}
                  onTravel={travel}
                  onRemove={design.removeTimelineSteps}
                />
              </OpenBar>
            )}
          </div>
          {compact && (
            // The phone's History sheet: non-modal, so the drawing shows each step above it.
            <div data-designer-ui className="contents">
              <Dialog
                open={editMode && historyOpen}
                onOpenChange={setHistoryOpen}
                variant="sheet"
                modal={false}
              >
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{t('layoutDesigner.ribbon.history')}</DialogTitle>
                  </DialogHeader>
                  <DialogBody>
                    <DesignerTimeline
                      sheet
                      steps={steps}
                      done={history.past.length}
                      onTravel={travel}
                      onRemove={design.removeTimelineSteps}
                    />
                  </DialogBody>
                </DialogContent>
              </Dialog>
            </div>
          )}
          {/* Under the toolbar, which has no room to spare; the desktop's View menu holds it. */}
          {(editMode || compact) && dirty && (
            <div
              data-designer-ui
              className={cn('absolute', compact ? COMPACT_NOT_SAVED : 'right-24')}
              style={underToolbar(104)}
            >
              <NotSavedMark className="shadow-md" />
            </div>
          )}
          {dropping && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-primary/10 ring-4 ring-primary ring-inset">
              <p className="rounded-md bg-card px-4 py-2 text-sm font-medium shadow-lg">
                {t('layoutDesigner.dropSiteType')}
              </p>
            </div>
          )}
          {pdfPick != null && (
            <PdfPagePicker
              pdf={pdfPick.pdf}
              onPick={(page) => {
                void pickPdfPage(page);
              }}
              onCancel={closePdf}
            />
          )}
        </>
      )}
      <DesignerConfirm
        confirm={confirm}
        site={site}
        placement={chargerPlacementOf(layout.settings)}
        onClose={() => {
          setConfirm(null);
        }}
        onOpenTheirs={() => {
          void reopenFromServer(true);
        }}
        onConfirm={(c) => {
          if (c.kind === 'reset') {
            void reopenFromServer(false);
          } else if (c.kind === 'stale') {
            void design.saveOverTheirs(styles.forSave);
          } else if (c.kind === 'older') {
            design.openOlder();
          } else if (c.kind === 'redraw') {
            design.applyRedraw(c.redraw);
          } else if (draft != null) {
            commit({ ...draft, floors: draft.floors.filter((_, k) => k !== c.index) });
            setFloorIndex(0);
          }
        }}
      />
    </div>
  );
}
