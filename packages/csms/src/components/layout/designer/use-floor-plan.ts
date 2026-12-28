// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The floor plan picture under the drawing: it is read from this browser or the
// server, placed from a picture or a PDF page, and shown on the ground.

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { type DraftStorage } from './draft-store';
import { checkFloorPlanUpload, floorPlanBlob, floorPlanBlobKey, planFileName } from './design-api';
import { isServerPlanKey } from './design-open';
import {
  initialCalibration,
  type DesignFloor,
  type Calibration,
  type Point,
} from '@evtivity/lib/site-layout-design';
import {
  MAX_PLAN_FILE_BYTES,
  MAX_PLAN_PICTURE_BYTES,
  openPlanPdf,
  planFileKind,
  readPlanImage,
  type PlanImage,
  type PlanPdf,
} from './plan-file';
import { pictureTooLargeText, planRefusalText } from './plan-errors';
import { deletePlanImage, loadPlanImage, newPlanImageKey, savePlanImage } from './plan-store';
import type { DesignerSceneApi } from './scene-api';

/** A dropped plan's longer side before it is scaled: about a parking lot across (derived, a view default). */
const PLAN_START_SPAN_M = 60;
/** A new plan shows the site through it. */
const PLAN_START_OPACITY = 0.7;

interface FloorPlanOptions {
  siteId: string;
  storage: DraftStorage;
  api: DesignerSceneApi | null;
  floor: DesignFloor | null;
  /**
   * Changes a floor of the drawing as it is at the time of the call, as one undo
   * step; false when the floor is gone.
   */
  changeFloor: (id: string, change: (floor: DesignFloor) => DesignFloor) => boolean;
  /** The middle of the canvas on the screen: where a picked file is placed. */
  canvasMiddle: () => { clientX: number; clientY: number } | null;
  notify: (text: string) => void;
}

export function useFloorPlan({
  siteId,
  storage,
  api,
  floor,
  changeFloor,
  canvasMiddle,
  notify,
}: FloorPlanOptions) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [planPicture, setPlanPicture] = useState<{ key: string; image: ImageBitmap } | null>(null);
  // The plan whose picture could not be had: its outline shows instead.
  const [lostKey, setLostKey] = useState<string | null>(null);
  const [planPreview, setPlanPreview] = useState<Calibration | null>(null);
  const [pdfPick, setPdfPick] = useState<{ pdf: PlanPdf; at: Point | null } | null>(null);

  // The picture of the shown floor's plan: this browser's copy of a plan not saved
  // yet, else the server's. Without it the plan outline stays with a notice.
  const planKey = floor?.plan?.imageKey ?? null;
  useEffect(() => {
    if (planKey == null) {
      setPlanPicture(null);
      return undefined;
    }
    // Cleared when the plan changes or the page leaves before the picture is read.
    const run = { live: true };
    const alive = (): boolean => run.live;
    let image: ImageBitmap | null = null;
    void (async () => {
      try {
        let blob = await loadPlanImage(storage, planKey);
        if (!alive()) return;
        if (blob == null && isServerPlanKey(planKey)) {
          try {
            blob = await queryClient.query({
              queryKey: floorPlanBlobKey(siteId, planKey),
              queryFn: () => floorPlanBlob(siteId, planKey),
              staleTime: Infinity,
            });
          } catch (err) {
            console.warn('The floor plan picture could not be downloaded', err);
            if (!alive()) return;
            setLostKey(planKey);
            notify(t('layoutDesigner.notice.planDownloadFailed'));
            return;
          }
          if (!alive()) return;
        }
        if (blob == null) {
          setPlanPicture(null);
          setLostKey(planKey);
          notify(t('layoutDesigner.notice.planMissing'));
          return;
        }
        image = await createImageBitmap(blob);
        if (alive()) {
          setLostKey(null);
          setPlanPicture({ key: planKey, image });
        } else image.close();
      } catch (err) {
        console.warn('The floor plan picture could not be read', err);
        if (!alive()) return;
        setLostKey(planKey);
        notify(t('layoutDesigner.notice.planReadFailed'));
      }
    })();
    return () => {
      run.live = false;
      image?.close();
    };
  }, [storage, planKey, siteId, queryClient, t, notify]);

  // The plan on the 3D ground: the draft's, or the one a drag is moving.
  const plan = floor?.plan ?? null;
  useEffect(() => {
    if (api == null) return;
    const cal = planPreview ?? plan?.calibration ?? null;
    if (plan == null || cal == null || planPicture?.key !== plan.imageKey) {
      api.setPlan(null);
      return;
    }
    api.setPlan({
      image: planPicture.image,
      widthPx: plan.widthPx,
      heightPx: plan.heightPx,
      calibration: cal,
      opacity: plan.opacity,
    });
  }, [api, plan, planPicture, planPreview]);

  const placePlan = async (image: PlanImage, at: Point | null) => {
    if (floor == null) return;
    if (image.blob.size > MAX_PLAN_PICTURE_BYTES) {
      notify(pictureTooLargeText(t));
      return;
    }
    // Asked now, not at Save: a plan the server cannot keep is not placed at all.
    try {
      await checkFloorPlanUpload(siteId, image.blob, planFileName(image.blob));
    } catch (err) {
      notify(planRefusalText(err, t));
      return;
    }
    const imageKey = newPlanImageKey();
    await savePlanImage(storage, imageKey, image.blob);
    const at2d = canvasMiddle();
    const middle = at2d == null ? null : (api?.groundAt(at2d) ?? null);
    const center = at ?? middle ?? { x: 0, z: 0 };
    // The user may have gone on drawing while the server checked the picture.
    const placed = changeFloor(floor.id, (now) => ({
      ...now,
      plan: {
        imageKey,
        widthPx: image.widthPx,
        heightPx: image.heightPx,
        calibration: initialCalibration(image.widthPx, image.heightPx, center, PLAN_START_SPAN_M),
        opacity: PLAN_START_OPACITY,
        locked: false,
      },
    }));
    if (!placed) {
      await deletePlanImage(storage, imageKey);
      return;
    }
    notify(t('layoutDesigner.notice.planPlaced'));
  };

  const importPlan = async (file: File, at: Point | null) => {
    const kind = planFileKind(file);
    if (kind == null) {
      notify(t('layoutDesigner.notice.planType'));
      return;
    }
    if (file.size > MAX_PLAN_FILE_BYTES) {
      notify(t('layoutDesigner.notice.planTooLarge', { mb: MAX_PLAN_FILE_BYTES / 1024 / 1024 }));
      return;
    }
    try {
      if (kind === 'image') {
        await placePlan(await readPlanImage(file), at);
        return;
      }
      const pdf = await openPlanPdf(file);
      if (pdf.pageCount === 1) {
        try {
          await placePlan(await pdf.page(1), at);
        } finally {
          pdf.close();
        }
        return;
      }
      setPdfPick({ pdf, at });
    } catch (err) {
      console.warn('The floor plan file could not be read', err);
      notify(t('layoutDesigner.notice.planReadFailed'));
    }
  };

  const pickPdfPage = async (page: number) => {
    const pick = pdfPick;
    if (pick == null) return;
    setPdfPick(null);
    try {
      await placePlan(await pick.pdf.page(page), pick.at);
    } catch (err) {
      console.warn('The PDF page could not be drawn as a floor plan', err);
      notify(t('layoutDesigner.notice.planReadFailed'));
    } finally {
      pick.pdf.close();
    }
  };

  const updatePlan = (change: Partial<NonNullable<DesignFloor['plan']>>) => {
    if (floor == null) return;
    changeFloor(floor.id, (now) =>
      now.plan == null ? now : { ...now, plan: { ...now.plan, ...change } },
    );
  };

  const closePdf = () => {
    pdfPick?.pdf.close();
    setPdfPick(null);
  };

  return {
    plan,
    /** The picture of the plan cannot be had: its outline stands for it. */
    planLost: plan != null && lostKey === plan.imageKey,
    /** The picture of the plan is on the ground, so its handles can show. */
    planShown: plan != null && planPicture?.key === plan.imageKey,
    pdfPick,
    setPlanPreview,
    importPlan,
    pickPdfPage,
    closePdf,
    updatePlan,
  };
}
