// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The designer's top toolbar, laid out like a CAD toolbar: File and the undo buttons, the
// workspace (Edit or
// View), then the tools by task, each group with its main tools as icons and
// a menu of all of them under its name: Site (site types, regenerate),
// Create (the element palette), Modify (the selection), Insert (the floor
// plan), Inspect (distances and warnings) and Select. The site's name, the
// save state and help sit at the right. View mode shows a small menu instead: Stations, Full
// Screen, Edit and Keys, and Save
// with the Not Saved mark while there is something to save. Edit opens it out
// into the full toolbar, and the button back stands where Edit stood.

import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BoxSelect,
  Blend,
  CircleHelp,
  Copy,
  Download,
  Ellipsis,
  Eye,
  FileImage,
  FlipHorizontal2,
  Group,
  History,
  ImageOff,
  LayoutTemplate,
  List,
  Lock,
  LockOpen,
  Maximize2,
  Minimize2,
  MousePointerClick,
  PanelLeftClose,
  PanelLeftOpen,
  PencilRuler,
  Redo2,
  RefreshCcw,
  RotateCcw,
  RotateCw,
  Ruler,
  Save,
  Shapes,
  SquareDashed,
  Trash2,
  TriangleAlert,
  Undo2,
  Ungroup,
  Upload,
} from 'lucide-react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useCaptionsFit } from './use-captions-fit';
import { useToolbarMorph } from './use-toolbar-morph';
import {
  RibbonCompact,
  RibbonDivider,
  RibbonGroup,
  RibbonMenuItem,
  RibbonSection,
} from './RibbonGroup';
import { ToolButton, ToolCaptions } from './ToolButton';

type RibbonKey =
  | 'fullScreen'
  | 'exitFullScreen'
  | 'label'
  | 'file'
  | 'save'
  | 'export'
  | 'import'
  | 'reset'
  | 'undo'
  | 'redo'
  | 'editMode'
  | 'viewMode'
  | 'mode'
  | 'editNow'
  | 'viewNow'
  | 'site'
  | 'siteType'
  | 'regenerate'
  | 'create'
  | 'modify'
  | 'turn'
  | 'mirror'
  | 'duplicate'
  | 'delete'
  | 'group'
  | 'ungroup'
  | 'lock'
  | 'unlock'
  | 'insert'
  | 'insertPlan'
  | 'inspect'
  | 'distances'
  | 'warnings'
  | 'select'
  | 'selectAll'
  | 'clearSelection'
  | 'boxSelect'
  | 'help'
  | 'history'
  | 'moreTools'
  | 'view';

export type CameraMode = 'plan' | 'orbit';
/** View looks around and opens charger popups; Edit changes the drawing. */
export type DesignerMode = 'view' | 'edit';

export interface DesignerRibbonProps {
  mode: DesignerMode;
  onMode: (mode: DesignerMode) => void;
  /** The site's name, the save state and notes, at the right. */
  status: React.ReactNode;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** The user may change the layout: without it only viewing, export and the view tools show. */
  canEdit: boolean;
  saving: boolean;
  dirty: boolean;
  /** There is something to save: a change, or a charger the saved layout does not hold. */
  canSave: boolean;
  /** Saves to the server; without it there is no Save button. */
  onSave?: (() => void) | undefined;
  onExport: () => void;
  onImport: (file: File) => void;
  onReset: () => void;
  onRegenerate: () => void;
  /** The site type tiles, in the Site menu. */
  siteTypes: (close: () => void) => React.ReactNode;
  /** The element palette, in the Create menu. */
  palette: (close: () => void) => React.ReactNode;
  selection: {
    count: number;
    grouped: boolean;
    pinned: boolean;
    /** Why Turn and Mirror, Duplicate and Delete are off for this selection. */
    turnRefused?: string | null;
    copyRefused?: string | null;
    removeRefused?: string | null;
  };
  onTurn: () => void;
  onMirror: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onPin: (on: boolean) => void;
  /** The current floor's plan, or null without one. */
  plan: { opacity: number; locked: boolean } | null;
  onPlanFile: (file: File) => void;
  onPlanOpacity: () => void;
  onPlanLock: () => void;
  onPlanRemove: () => void;
  showGaps: boolean;
  onShowGaps: (on: boolean) => void;
  showWarnings: boolean;
  onShowWarnings: (on: boolean) => void;
  boxTool: boolean;
  onBoxTool: (on: boolean) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  helpOpen: boolean;
  onHelp: () => void;
  /** Where the scene's station list and keyboard help buttons render (its toolbar slot). */
  stageTools: (el: HTMLDivElement | null) => void;
  fullScreen: boolean;
  onFullScreen: () => void;
  /** The phone layout: one top bar row and the More Tools sheet. */
  compact?: boolean;
  /** The phone layout from 640 px wide: the name under each top bar icon. */
  captions?: boolean;
  browserOpen?: boolean;
  onBrowser?: () => void;
  historyOpen?: boolean;
  onHistory?: () => void;
  moreOpen?: boolean;
  onMore?: (open: boolean) => void;
  /** The navigation tools the phone's navigation bar leaves out, as rows of the View section. */
  viewTools?: (close: () => void) => React.ReactNode;
}

export function DesignerRibbon(props: DesignerRibbonProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const planRef = useRef<HTMLInputElement>(null);
  const tool = (key: RibbonKey): string => t(`layoutDesigner.ribbon.${key}`);
  const edit = props.mode === 'edit';
  const none = props.selection.count === 0;
  const { plan, onSave } = props;
  const run = (fn: () => void, close: () => void) => () => {
    fn();
    close();
  };
  const file = (
    <RibbonGroup
      label={tool('file')}
      menu={(close) => (
        <>
          {onSave != null && (
            <RibbonMenuItem
              icon={Save}
              label={tool('save')}
              disabled={props.saving || !props.canSave}
              onClick={run(onSave, close)}
            />
          )}
          <RibbonMenuItem
            icon={Download}
            label={tool('export')}
            onClick={run(props.onExport, close)}
          />
          {props.canEdit && (
            <>
              <RibbonMenuItem
                icon={Upload}
                label={tool('import')}
                onClick={run(() => fileRef.current?.click(), close)}
              />
              <RibbonMenuItem
                icon={RotateCcw}
                label={tool('reset')}
                onClick={run(props.onReset, close)}
              />
            </>
          )}
        </>
      )}
    >
      {onSave != null && (
        <ToolButton
          large
          label={tool('save')}
          caption={t('layoutDesigner.ribbon.short.save')}
          icon={Save}
          disabled={props.saving || !props.canSave}
          onClick={onSave}
        />
      )}
      {props.canEdit && (
        <>
          <ToolButton
            label={tool('undo')}
            icon={Undo2}
            disabled={!props.canUndo}
            onClick={props.onUndo}
          />
          <ToolButton
            label={tool('redo')}
            icon={Redo2}
            disabled={!props.canRedo}
            onClick={props.onRedo}
          />
        </>
      )}
    </RibbonGroup>
  );
  const mode = (
    <RibbonGroup
      key="mode"
      bare={!edit}
      label={tool('mode')}
      menu={(close) => (
        <>
          <RibbonMenuItem
            icon={PencilRuler}
            label={tool('editMode')}
            pressed={edit}
            onClick={run(() => {
              props.onMode('edit');
            }, close)}
          />
          <RibbonMenuItem
            icon={Eye}
            label={tool('viewMode')}
            pressed={!edit}
            onClick={run(() => {
              props.onMode('view');
            }, close)}
          />
        </>
      )}
    >
      <ToolButton
        large
        label={tool(edit ? 'viewMode' : 'editMode')}
        icon={edit ? Eye : PencilRuler}
        onClick={() => {
          props.onMode(edit ? 'view' : 'edit');
        }}
      />
    </RibbonGroup>
  );
  const editTools = edit ? (
    <>
      <RibbonDivider />
      <RibbonGroup
        label={tool('site')}
        menuClassName="w-max"
        menu={(close) => (
          <>
            {props.siteTypes(close)}
            {/* The sheet has no Site icons: Regenerate is a row under the tiles. */}
            {props.compact === true && (
              <RibbonMenuItem
                icon={RefreshCcw}
                label={tool('regenerate')}
                onClick={run(props.onRegenerate, close)}
              />
            )}
          </>
        )}
      >
        {(toggle) => (
          <>
            <ToolButton large label={tool('siteType')} icon={LayoutTemplate} onClick={toggle} />
            <ToolButton
              label={tool('regenerate')}
              caption={t('layoutDesigner.ribbon.short.regenerate')}
              icon={RefreshCcw}
              onClick={props.onRegenerate}
            />
          </>
        )}
      </RibbonGroup>
      <RibbonGroup startOpen label={tool('create')} menuClassName="w-max" menu={props.palette}>
        {(toggle) => <ToolButton large label={tool('create')} icon={Shapes} onClick={toggle} />}
      </RibbonGroup>
      <RibbonGroup
        label={tool('modify')}
        menu={(close) => (
          <>
            <RibbonMenuItem
              icon={RotateCw}
              label={tool('turn')}
              reason={props.selection.turnRefused}
              disabled={none}
              onClick={run(props.onTurn, close)}
            />
            <RibbonMenuItem
              icon={FlipHorizontal2}
              label={tool('mirror')}
              reason={props.selection.turnRefused}
              disabled={none}
              onClick={run(props.onMirror, close)}
            />
            <RibbonMenuItem
              icon={Copy}
              label={tool('duplicate')}
              reason={props.selection.copyRefused}
              disabled={none}
              onClick={run(props.onDuplicate, close)}
            />
            <RibbonMenuItem
              icon={Trash2}
              label={tool('delete')}
              reason={props.selection.removeRefused}
              disabled={none}
              onClick={run(props.onDelete, close)}
            />
            <RibbonMenuItem
              icon={Group}
              label={tool('group')}
              disabled={props.selection.count < 2 || props.selection.grouped}
              onClick={run(props.onGroup, close)}
            />
            <RibbonMenuItem
              icon={Ungroup}
              label={tool('ungroup')}
              disabled={!props.selection.grouped}
              onClick={run(props.onUngroup, close)}
            />
            <RibbonMenuItem
              icon={props.selection.pinned ? LockOpen : Lock}
              label={tool(props.selection.pinned ? 'unlock' : 'lock')}
              disabled={none}
              onClick={run(() => {
                props.onPin(!props.selection.pinned);
              }, close)}
            />
          </>
        )}
      >
        <ToolButton
          large
          label={tool('turn')}
          caption={t('layoutDesigner.ribbon.short.turn')}
          icon={RotateCw}
          reason={props.selection.turnRefused}
          disabled={none}
          onClick={props.onTurn}
        />
        <ToolButton
          label={tool('mirror')}
          reason={props.selection.turnRefused}
          icon={FlipHorizontal2}
          disabled={none}
          onClick={props.onMirror}
        />
        <ToolButton
          label={tool('duplicate')}
          reason={props.selection.copyRefused}
          icon={Copy}
          disabled={none}
          onClick={props.onDuplicate}
        />
        <ToolButton
          label={tool('delete')}
          reason={props.selection.removeRefused}
          icon={Trash2}
          disabled={none}
          onClick={props.onDelete}
        />
      </RibbonGroup>
      <RibbonGroup
        label={tool('insert')}
        menu={(close) => (
          <>
            <RibbonMenuItem
              icon={FileImage}
              label={tool('insertPlan')}
              onClick={run(() => planRef.current?.click(), close)}
            />
            <RibbonMenuItem
              icon={Blend}
              label={t('layoutDesigner.tools.planOpacity', {
                percent: Math.round((plan?.opacity ?? 1) * 100),
              })}
              disabled={plan == null}
              onClick={run(props.onPlanOpacity, close)}
            />
            <RibbonMenuItem
              icon={plan?.locked === true ? LockOpen : Lock}
              label={t(`layoutDesigner.tools.${plan?.locked === true ? 'unlockPlan' : 'lockPlan'}`)}
              disabled={plan == null}
              onClick={run(props.onPlanLock, close)}
            />
            <RibbonMenuItem
              icon={ImageOff}
              label={t('layoutDesigner.tools.removePlan')}
              disabled={plan == null}
              onClick={run(props.onPlanRemove, close)}
            />
          </>
        )}
      >
        <ToolButton
          large
          label={tool('insertPlan')}
          caption={t('layoutDesigner.ribbon.short.insertPlan')}
          icon={FileImage}
          onClick={() => planRef.current?.click()}
        />
      </RibbonGroup>
      <RibbonGroup
        label={tool('inspect')}
        menu={(close) => (
          <>
            <RibbonMenuItem
              icon={Ruler}
              label={tool('distances')}
              pressed={props.showGaps}
              onClick={run(() => {
                props.onShowGaps(!props.showGaps);
              }, close)}
            />
            <RibbonMenuItem
              icon={TriangleAlert}
              label={tool('warnings')}
              pressed={props.showWarnings}
              onClick={run(() => {
                props.onShowWarnings(!props.showWarnings);
              }, close)}
            />
          </>
        )}
      >
        <ToolButton
          large
          label={tool('distances')}
          icon={Ruler}
          pressed={props.showGaps}
          onClick={() => {
            props.onShowGaps(!props.showGaps);
          }}
        />
        <ToolButton
          label={tool('warnings')}
          icon={TriangleAlert}
          pressed={props.showWarnings}
          onClick={() => {
            props.onShowWarnings(!props.showWarnings);
          }}
        />
      </RibbonGroup>
      <RibbonGroup
        label={tool('select')}
        menu={(close) => (
          <>
            <RibbonMenuItem
              icon={MousePointerClick}
              label={tool('selectAll')}
              onClick={run(props.onSelectAll, close)}
            />
            <RibbonMenuItem
              icon={SquareDashed}
              label={tool('clearSelection')}
              disabled={none}
              onClick={run(props.onClearSelection, close)}
            />
            <RibbonMenuItem
              icon={BoxSelect}
              label={tool('boxSelect')}
              pressed={props.boxTool}
              onClick={run(() => {
                props.onBoxTool(!props.boxTool);
              }, close)}
            />
          </>
        )}
      >
        <ToolButton
          large
          label={tool('boxSelect')}
          icon={BoxSelect}
          pressed={props.boxTool}
          onClick={() => {
            props.onBoxTool(!props.boxTool);
          }}
        />
      </RibbonGroup>
    </>
  ) : null;
  const inputs = (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file != null) props.onImport(file);
          e.target.value = '';
        }}
      />
      <input
        ref={planRef}
        type="file"
        accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file != null) props.onPlanFile(file);
          e.target.value = '';
        }}
      />
    </>
  );
  const announce = <ModeAnnouncement edit={edit} />;
  const barRef = useRef<HTMLDivElement>(null);
  // In a narrow window the full toolbar moves closer together before it takes a second row.
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const roomy = useCaptionsFit(
    bar,
    `${i18n.language}:${String(edit)}:${String(props.status != null)}`,
  );
  const setBarRef = useCallback((el: HTMLDivElement | null) => {
    barRef.current = el;
    setBar(el);
  }, []);
  useToolbarMorph(barRef, edit, props.compact === true ? 'right' : 'left');
  if (props.compact === true) {
    return (
      <CompactRibbon
        {...props}
        barRef={barRef}
        tools={
          <>
            {file}
            {props.canEdit && mode}
            {editTools}
          </>
        }
        inputs={
          <>
            {inputs}
            {announce}
          </>
        }
      />
    );
  }
  const viewTools = (
    <div className="flex items-center justify-evenly gap-1 px-1">
      <ToolButton
        large
        label={t(
          props.browserOpen === true ? 'layoutDesigner.browser.close' : 'sites.layoutView.showList',
        )}
        caption={t('layoutDesigner.ribbon.short.list')}
        icon={List}
        pressed={props.browserOpen === true}
        onClick={() => {
          props.onBrowser?.();
        }}
      />
      <FullScreenButton {...props} large />
    </div>
  );
  return (
    <ToolCaptions.Provider value>
      <div
        role="toolbar"
        aria-label={t('layoutDesigner.ribbon.label')}
        ref={setBarRef}
        className={cn(
          'pointer-events-auto flex rounded-lg border bg-card/95 px-2 py-1 shadow-md',
          edit && !roomy && 'gap-x-0 px-0 *:px-0 [&_button]:min-w-0 [&_button]:px-1',
          edit ? 'w-full flex-wrap items-end gap-y-1' : 'w-fit max-w-full items-center',
        )}
      >
        {props.canEdit ? (
          <SameWidth shown={edit ? file : viewTools} other={edit ? viewTools : file} />
        ) : (
          viewTools
        )}
        {props.canEdit && <RibbonDivider key="mode-line" />}
        {props.canEdit && mode}
        {editTools}
        {!edit && onSave != null && props.canSave && (
          <>
            <RibbonDivider />
            <ToolButton
              large
              label={tool('save')}
              caption={t('layoutDesigner.ribbon.short.save')}
              icon={Save}
              disabled={props.saving}
              onClick={onSave}
            />
            {props.dirty && <NotSavedMark className="mx-1" />}
          </>
        )}
        <div
          key="status"
          className={cn(
            'flex items-center gap-2 self-center',
            // It fills the rest of the row, and is never narrower than what it says.
            edit && 'flex-1 basis-0 justify-end px-2 empty:px-0',
          )}
        >
          {props.status}
        </div>
        {!edit && <RibbonDivider />}
        <div
          key="end"
          className={cn(
            'flex shrink-0 items-start gap-1',
            edit && !roomy && 'gap-0',
            edit ? 'ml-auto self-start' : 'self-center',
          )}
        >
          <ToolCaptions.Provider value={!edit || roomy}>
            {edit && <FullScreenButton {...props} />}
            <div
              key="slot"
              ref={props.stageTools}
              className={cn(
                'flex items-center gap-1',
                // The scene draws these with a name of their own (`aria-label`).
                edit && !roomy && 'gap-0 [&_button>span:last-child]:hidden',
              )}
            />
            {edit && (
              <ToolButton
                label={tool('help')}
                caption={t('layoutDesigner.ribbon.short.help')}
                icon={CircleHelp}
                pressed={props.helpOpen}
                onClick={props.onHelp}
              />
            )}
          </ToolCaptions.Provider>
        </div>
      </div>
      {inputs}
      {announce}
    </ToolCaptions.Provider>
  );
}

/** Full Screen, on while the designer fills the screen. */
function FullScreenButton({
  fullScreen,
  onFullScreen,
  large = false,
}: Pick<DesignerRibbonProps, 'fullScreen' | 'onFullScreen'> & {
  /** View mode: a larger icon and a name that stays the same, so the bar keeps its width. */
  large?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ToolButton
      large={large}
      {...(large ? { caption: t('layoutDesigner.ribbon.short.fullScreen') } : {})}
      label={t(`layoutDesigner.ribbon.${fullScreen ? 'exitFullScreen' : 'fullScreen'}`)}
      icon={fullScreen ? Minimize2 : Maximize2}
      pressed={fullScreen}
      onClick={onFullScreen}
    />
  );
}

/** The mark that changes are not on the server yet, its tooltip says where they are. */
export function NotSavedMark({ className }: { className?: string }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Tooltip side="bottom" content={t('layoutDesigner.notSavedHelp')}>
      <Badge variant="warning" className={cn('whitespace-nowrap', className)}>
        {t('layoutDesigner.notSaved')}
      </Badge>
    </Tooltip>
  );
}

/** Tells a screen reader which mode a click on Edit or View led to. */
function ModeAnnouncement({ edit }: { edit: boolean }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <p className="sr-only" aria-live="polite" data-testid="designer-mode">
      {t(`layoutDesigner.ribbon.${edit ? 'editNow' : 'viewNow'}`)}
    </p>
  );
}

/**
 * Shows one of two groups in the width of the wider one, in every language: what
 * stands before Edit and before View takes the same room, so both buttons stand
 * at the same place.
 */
function SameWidth({
  shown,
  other,
}: {
  shown: React.ReactNode;
  other: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="grid shrink-0">
      <div className="[grid-area:1/1]">{shown}</div>
      <div aria-hidden="true" inert className="invisible h-0 overflow-hidden [grid-area:1/1]">
        {other}
      </div>
    </div>
  );
}

/**
 * The phone layout's top bar: Browser, Save, Undo, Redo, Edit
 * or View and More Tools in one row, icons only below 640 px, History too
 * from 640 px; More Tools opens a bottom sheet with every toolbar group as a
 * section and the View tools (History among them on a phone). View mode shows
 * a small bar at the right with buttons of the same width: Stations, Full
 * Screen, Edit and More Tools, and Save while there is something to save.
 */
/** The buttons of the phone's full bar below 640 px (History joins them from there). */
const COMPACT_BUTTONS = 6;

function CompactRibbon(
  props: DesignerRibbonProps & {
    barRef: React.RefObject<HTMLDivElement | null>;
    tools: React.ReactNode;
    inputs: React.ReactNode;
  },
): React.JSX.Element {
  const { t } = useTranslation();
  const tool = (key: RibbonKey): string => t(`layoutDesigner.ribbon.${key}`);
  const edit = props.mode === 'edit';
  const moreOpen = props.moreOpen === true;
  const browserOpen = props.browserOpen === true;
  const onMore = (open: boolean) => {
    props.onMore?.(open);
  };
  const close = () => {
    onMore(false);
  };
  // Six 44 px buttons are what a 375 px phone holds beside the page's padding: below
  // 640 px (no names under the icons) History is a row of the sheet.
  const historyInBar = props.captions === true;
  const canSave = props.onSave != null && (edit || props.canSave);
  const browser = (
    <ToolButton
      key="browser"
      {...(edit
        ? {
            label: t(browserOpen ? 'layoutDesigner.browser.close' : 'layoutDesigner.browser.label'),
            caption: t('layoutDesigner.browser.label'),
            icon: browserOpen ? PanelLeftClose : PanelLeftOpen,
          }
        : {
            label: t(browserOpen ? 'layoutDesigner.browser.close' : 'sites.layoutView.showList'),
            caption: t('layoutDesigner.ribbon.short.list'),
            icon: List,
          })}
      pressed={browserOpen}
      onClick={() => {
        props.onBrowser?.();
      }}
    />
  );
  const save = canSave && (
    <ToolButton
      key="save"
      label={tool('save')}
      caption={t('layoutDesigner.ribbon.short.save')}
      icon={Save}
      disabled={props.saving || !props.canSave}
      onClick={() => {
        props.onSave?.();
      }}
    />
  );
  const mode = props.canEdit && (
    <ToolButton
      key="mode"
      label={tool(edit ? 'viewMode' : 'editMode')}
      icon={edit ? Eye : PencilRuler}
      onClick={() => {
        props.onMode(edit ? 'view' : 'edit');
      }}
    />
  );
  const more = (
    <ToolButton
      key="more"
      label={tool('moreTools')}
      caption={t('layoutDesigner.ribbon.short.moreTools')}
      icon={Ellipsis}
      pressed={moreOpen}
      onClick={() => {
        onMore(!moreOpen);
      }}
    />
  );
  const fullScreen = <FullScreenButton key="full-screen" {...props} large={historyInBar} />;
  // Counted from the right, the mode button has the same place in both lists.
  const buttons = (
    edit
      ? [
          browser,
          save,
          <ToolButton
            key="undo"
            label={tool('undo')}
            icon={Undo2}
            disabled={!props.canUndo}
            onClick={props.onUndo}
          />,
          <ToolButton
            key="redo"
            label={tool('redo')}
            icon={Redo2}
            disabled={!props.canRedo}
            onClick={props.onRedo}
          />,
          mode,
          historyInBar && (
            <ToolButton
              key="history"
              label={tool('history')}
              icon={History}
              pressed={props.historyOpen === true}
              onClick={() => {
                props.onHistory?.();
              }}
            />
          ),
          more,
        ]
      : historyInBar
        ? [browser, save, mode, fullScreen, more]
        : [browser, fullScreen, save, mode, more]
  ).filter((b): b is React.JSX.Element => b !== false);
  const full = historyInBar ? COMPACT_BUTTONS + 1 : COMPACT_BUTTONS;
  const edges = historyInBar ? 10 : 6;
  return (
    <>
      <ToolCaptions.Provider value={props.captions === true}>
        <div
          ref={props.barRef}
          role="toolbar"
          aria-label={t('layoutDesigner.ribbon.label')}
          className={cn(
            'pointer-events-auto ml-auto flex items-end rounded-lg border bg-card/95 shadow-md',
            // The buttons share the bar's width, so all of them stay on the screen of any
            // phone (44 px each from 375 px).
            historyInBar ? 'p-1' : 'p-0.5 [&_button]:w-full! [&_button]:px-0!',
          )}
          // The small View bar: as many of the full bar's button widths as it has buttons.
          style={{
            width: `calc((100% - ${String(edges)}px) * ${String(buttons.length)} / ${String(full)} + ${String(edges)}px)`,
          }}
        >
          {buttons.map((b) => (
            <div
              key={b.key}
              className={cn(
                'flex min-w-0 flex-1 justify-center *:min-w-0',
                !historyInBar && '*:flex-1',
              )}
            >
              {b}
            </div>
          ))}
        </div>
      </ToolCaptions.Provider>
      {/* The scene's Stations and Keys buttons live in the sheet; while it is closed they
          render into this hidden slot, so the scene does not draw its own. */}
      {!moreOpen && <div ref={props.stageTools} hidden />}
      <div data-designer-ui className="contents">
        <Dialog open={moreOpen} onOpenChange={onMore} variant="sheet">
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{tool('moreTools')}</DialogTitle>
              <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                {props.status}
                {t(
                  props.saving
                    ? 'layoutDesigner.saving'
                    : props.dirty
                      ? 'layoutDesigner.ribbon.unsaved'
                      : 'layoutDesigner.upToDate',
                )}
              </p>
            </DialogHeader>
            <DialogBody>
              <RibbonCompact.Provider value={{ close }}>
                {props.tools}
                <RibbonSection label={tool('view')} startOpen={!edit}>
                  {edit && !historyInBar && (
                    <RibbonMenuItem
                      icon={History}
                      label={tool('history')}
                      onClick={() => {
                        close();
                        props.onHistory?.();
                      }}
                    />
                  )}
                  {/* View mode has it in the bar. */}
                  {edit && (
                    <RibbonMenuItem
                      icon={props.fullScreen ? Minimize2 : Maximize2}
                      label={tool(props.fullScreen ? 'exitFullScreen' : 'fullScreen')}
                      pressed={props.fullScreen}
                      onClick={() => {
                        props.onFullScreen();
                        close();
                      }}
                    />
                  )}
                  {props.viewTools?.(close)}
                  {/* The scene puts its buttons in one row: here they stack as rows. */}
                  <div
                    ref={props.stageTools}
                    className="flex flex-col *:flex-col *:items-stretch *:gap-0.5"
                  />
                  <RibbonMenuItem
                    icon={CircleHelp}
                    label={tool('help')}
                    pressed={props.helpOpen}
                    onClick={() => {
                      props.onHelp();
                      close();
                    }}
                  />
                </RibbonSection>
              </RibbonCompact.Provider>
            </DialogBody>
          </DialogContent>
        </Dialog>
      </div>
      {props.inputs}
    </>
  );
}
