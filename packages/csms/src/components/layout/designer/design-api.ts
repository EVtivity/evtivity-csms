// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site layout design on the server: load, save with the revision it was
// loaded at, and the floor plan pictures (upload, then read by a download URL).

import { sendStorageUpload, type StorageUploadTicket } from '@evtivity/lib/storage-upload';
import type { StoredSiteLayoutDesign } from '@evtivity/lib/site-layout-design';
import { api } from '@/lib/api';

export const siteLayoutDesignKey = (siteId: string): readonly unknown[] => [
  'sites',
  siteId,
  'layout-design',
];

/** The picture of one floor plan, cached for the page (a plan id never changes its picture). */
export const floorPlanBlobKey = (siteId: string, planId: string): readonly unknown[] => [
  ...siteLayoutDesignKey(siteId),
  'floor-plans',
  planId,
];

export interface SiteLayoutDesignReply {
  /** 0 when the site has no saved design. */
  revision: number;
  document: StoredSiteLayoutDesign | null;
  updatedAt: string | null;
  updatedBy: { id: string; name: string | null } | null;
}

export interface SiteLayoutDesignSaved {
  revision: number;
  updatedAt: string;
}

const base = (siteId: string): string => `/v1/sites/${encodeURIComponent(siteId)}/layout-design`;

export function fetchSiteLayoutDesign(siteId: string): Promise<SiteLayoutDesignReply> {
  return api.get<SiteLayoutDesignReply>(base(siteId));
}

/** Saves the design; a newer save by someone else answers 409 SITE_LAYOUT_DESIGN_STALE. */
export function saveSiteLayoutDesign(
  siteId: string,
  revision: number,
  document: StoredSiteLayoutDesign,
): Promise<SiteLayoutDesignSaved> {
  return api.put<SiteLayoutDesignSaved>(base(siteId), { revision, document });
}

/** Thrown when storage refuses the picture after the API issued the upload URL. */
export class FloorPlanUploadError extends Error {
  constructor(readonly status: number) {
    super(`Floor plan upload failed with status ${String(status)}`);
    this.name = 'FloorPlanUploadError';
  }
}

/** Thrown when the upload to the storage ended without an answer of the storage. */
export class FloorPlanUploadBrokenError extends Error {
  constructor(cause: unknown) {
    super('Floor plan upload ended without an answer', { cause });
    this.name = 'FloorPlanUploadBrokenError';
  }
}

/**
 * Whether the server takes a floor plan picture now (storage is set up, the
 * site has room for one more): rejects with its reason. Stores nothing.
 */
export async function checkFloorPlanUpload(
  siteId: string,
  blob: Blob,
  fileName: string,
): Promise<void> {
  await api.post(`${base(siteId)}/floor-plans/upload-url`, {
    fileName,
    contentType: blob.type,
    fileSize: blob.size,
  });
}

/** The file name a floor plan picture is uploaded under. */
export function planFileName(blob: Blob): string {
  const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png';
  return `floor-plan.${ext}`;
}

/** Uploads a floor plan picture and returns its plan id (the floor's `plan.imageKey`). */
export async function uploadFloorPlan(
  siteId: string,
  blob: Blob,
  fileName: string,
): Promise<string> {
  const declared = { fileName, contentType: blob.type, fileSize: blob.size };
  const ticket = await api.post<StorageUploadTicket & { s3Key: string; s3Bucket: string }>(
    `${base(siteId)}/floor-plans/upload-url`,
    declared,
  );
  const sent = await sendStorageUpload(ticket, blob).catch((err: unknown) => {
    throw new FloorPlanUploadBrokenError(err);
  });
  if (!sent.ok) throw new FloorPlanUploadError(sent.status);
  const plan = await api.post<{ id: string }>(`${base(siteId)}/floor-plans`, {
    ...declared,
    s3Key: ticket.s3Key,
    s3Bucket: ticket.s3Bucket,
  });
  return plan.id;
}

/** The picture of a stored floor plan. */
export async function floorPlanBlob(
  siteId: string,
  planId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Blob> {
  const { downloadUrl } = await api.get<{ downloadUrl: string }>(
    `${base(siteId)}/floor-plans/${encodeURIComponent(planId)}/download-url`,
  );
  const res = await fetchImpl(downloadUrl);
  if (!res.ok) throw new Error(`Floor plan download failed with status ${String(res.status)}`);
  return res.blob();
}
