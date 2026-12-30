// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { STATION_IMAGE_MAX_BYTES } from '@evtivity/lib/upload-limits';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ImageIcon, Star } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { TabPanel } from '@/components/ui/tab-panel';
import { UploadButton } from '@/components/upload-button';
import { MakeDefaultButton } from '@/components/make-default-button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Toggle } from '@/components/ui/toggle';
import { Label } from '@/components/ui/label';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { useStorageGuard } from '@/components/StorageUnavailableDialog';
import { FileViewerDialog, type ViewerFile } from '@/components/FileViewerDialog';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { sendStorageUpload, type StorageUploadTicket } from '@evtivity/lib/storage-upload';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { ProgressLine } from '@/components/ui/progress-line';
import { EmptyState } from '@/components/ui/content-state';
import { PrevNextButtons } from '@/components/ui/prev-next-buttons';
import { RemovableChip } from '@/components/ui/removable-chip';
import { FormField } from '@/components/ui/form-field';
import { useHasPermission } from '@/lib/auth';

interface StationImage {
  id: number;
  stationId: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  s3Key: string;
  s3Bucket: string;
  caption: string | null;
  tags: string[];
  isDriverVisible: boolean;
  isMainImage: boolean;
  sortOrder: number;
  uploadedBy: string | null;
  createdAt: string;
}

interface StationImagesProps {
  stationId: string;
}

/** Raster images only: the API refuses SVG and re-encodes every upload. */
const STATION_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp';

export function StationImages({ stationId }: StationImagesProps): React.JSX.Element {
  const { t } = useTranslation();
  // Every image change (upload, caption, tags, driver visible, main image, delete) needs stations:write.
  const canWrite = useHasPermission('stations:write');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const storage = useStorageGuard();

  // The picture a person chose, by id: a changed list never puts another one in its place unsaid.
  const [selected, setSelected] = useState<{ id: number; index: number; name: string } | null>(
    null,
  );
  // The shown picture was deleted by somebody else: none is shown until a person chooses one.
  const [choosing, setChoosing] = useState(false);
  const [mainImageUrl, setMainImageUrl] = useState<string | null>(null);
  const [mainImageLoading, setMainImageLoading] = useState(false);
  const [thumbnailUrls, setThumbnailUrls] = useState<Map<number, string>>(new Map());
  const [viewerOpen, setViewerOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    name: string;
    current: number;
    total: number;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StationImage | null>(null);
  const [driverVisiblePending, setDriverVisiblePending] = useState<boolean | null>(null);
  const [newTag, setNewTag] = useState('');
  const deletedHere = useRef(new Set<number>());

  const queryKey = ['stations', stationId, 'images'];

  const {
    data: images = [],
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey,
    queryFn: () => api.get<StationImage[]>(`/v1/stations/${stationId}/images`),
  });

  const chosenIndex = selected == null ? 0 : images.findIndex((i) => i.id === selected.id);
  const selectedIndex =
    chosenIndex >= 0 ? chosenIndex : Math.min(selected?.index ?? 0, Math.max(images.length - 1, 0));
  const selectedImage = choosing ? null : (images[selectedIndex] ?? null);

  function selectIndex(index: number): void {
    const image = images[index];
    if (image == null) return;
    setChoosing(false);
    setSelected({ id: image.id, index, name: image.fileName });
  }

  // A caption that is being typed stays when the pictures are read again.
  const [{ caption: captionValue }, setCaption, takeNextCaption] = useLoadedValues(
    { caption: selectedImage?.caption ?? '' },
    undefined,
    { recordId: String(selectedImage?.id ?? '') },
  );

  // Fetch main image URL when selected index changes
  useEffect(() => {
    if (selectedImage == null) {
      setMainImageUrl(null);
      return;
    }
    setMainImageLoading(true);
    setMainImageUrl(null);
    api
      .get<{ downloadUrl: string }>(
        `/v1/stations/${stationId}/images/${String(selectedImage.id)}/download-url`,
      )
      .then(({ downloadUrl }) => {
        setMainImageUrl(downloadUrl);
      })
      .catch(() => {
        setMainImageUrl(null);
      })
      .finally(() => {
        setMainImageLoading(false);
      });
  }, [selectedImage?.id, stationId]);

  // Fetch thumbnail URLs lazily
  useEffect(() => {
    for (const image of images) {
      if (thumbnailUrls.has(image.id)) continue;
      api
        .get<{ downloadUrl: string }>(
          `/v1/stations/${stationId}/images/${String(image.id)}/download-url`,
        )
        .then(({ downloadUrl }) => {
          setThumbnailUrls((prev) => {
            const next = new Map(prev);
            next.set(image.id, downloadUrl);
            return next;
          });
        })
        .catch(() => {});
    }
  }, [images, stationId, thumbnailUrls]);

  // The shown picture left the list. Deleted here, its neighbor takes its place; deleted by somebody
  // else, that is said and no picture is shown, so nobody changes the neighbor by mistake.
  useEffect(() => {
    if (choosing) {
      if (images.length === 0) setChoosing(false);
      return;
    }
    if (selected != null && images.some((image) => image.id === selected.id)) return;
    if (selected != null && !deletedHere.current.has(selected.id)) {
      toast({
        title: t('stations.imageGone', { name: selected.name }),
        variant: 'warning',
      });
      setDeleteTarget(null);
      setDriverVisiblePending(null);
      setSelected(null);
      setChoosing(true);
      return;
    }
    setSelected(
      selectedImage == null
        ? null
        : { id: selectedImage.id, index: selectedIndex, name: selectedImage.fileName },
    );
  }, [choosing, images, selected, selectedImage, selectedIndex, t, toast]);

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey });
    setThumbnailUrls(new Map());
  }, [queryClient, queryKey]);

  const updateMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: ({ imageId, body }: { imageId: number; body: Record<string, unknown> }) =>
      api.patch(`/v1/stations/${stationId}/images/${String(imageId)}`, body),
    // Also after a refusal: the picture may be gone.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (imageId: number) =>
      api.delete(`/v1/stations/${stationId}/images/${String(imageId)}`),
    onSuccess: (_data, imageId) => {
      deletedHere.current.add(imageId);
      setDeleteTarget(null);
    },
    onSettled: () => {
      invalidate();
    },
  });

  const setMainMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (imageId: number) =>
      api.post(`/v1/stations/${stationId}/images/${String(imageId)}/set-main`, {}),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  // A first look before the upload; the API checks the content.
  function isStationImage(file: File): boolean {
    return (
      STATION_IMAGE_ACCEPT.split(',').includes(file.type) && file.size <= STATION_IMAGE_MAX_BYTES
    );
  }

  async function handleUpload(files: FileList): Promise<void> {
    if (![...files].every(isStationImage)) {
      toast({
        title: t('stations.uploadFailed'),
        description: t('stations.imageFormats'),
        variant: 'destructive',
      });
      if (fileInputRef.current != null) fileInputRef.current.value = '';
      return;
    }
    setUploading(true);
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file == null) continue;
        setUploadProgress({ name: file.name, current: i + 1, total: files.length });

        const ticket = await api.post<
          StorageUploadTicket & {
            s3Key: string;
            s3Bucket: string;
          }
        >(`/v1/stations/${stationId}/images/upload-url`, {
          fileName: file.name,
          contentType: file.type || 'image/jpeg',
          fileSize: file.size,
        });

        // Storage enforces the presigned upload: this key, this type, at most this size.
        const { s3Key, s3Bucket } = ticket;
        const uploadRes = await sendStorageUpload(ticket, file);
        if (!uploadRes.ok) {
          throw new Error(t('stations.uploadFailed'));
        }

        await api.post(`/v1/stations/${stationId}/images`, {
          fileName: file.name,
          fileSize: file.size,
          contentType: file.type || 'image/jpeg',
          s3Key,
          s3Bucket,
        });
      }
      invalidate();
    } catch (err) {
      if (!storage.handleUploadError(err)) {
        toast({
          title: getErrorMessage(err, t, 'stations.uploadFailed'),
          variant: 'destructive',
        });
      }
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current != null) {
        fileInputRef.current.value = '';
      }
    }
  }

  function handleCaptionBlur(): void {
    if (selectedImage == null) return;
    const trimmed = captionValue.trim();
    const current = selectedImage.caption ?? '';
    if (trimmed === current) return;
    takeNextCaption({ caption: captionValue });
    updateMutation.mutate({
      imageId: selectedImage.id,
      body: { caption: trimmed === '' ? null : trimmed },
    });
  }

  /** The API applies the difference from the shown tags: a tag another user added stays. */
  function updateTags(image: StationImage, tags: string[]): void {
    updateMutation.mutate({ imageId: image.id, body: { tags, base: { tags: image.tags } } });
  }

  function handleAddTag(): void {
    if (selectedImage == null) return;
    const tag = newTag.trim();
    if (tag === '' || selectedImage.tags.includes(tag)) {
      setNewTag('');
      return;
    }
    updateTags(selectedImage, [...selectedImage.tags, tag]);
    setNewTag('');
  }

  function handleRemoveTag(tag: string): void {
    if (selectedImage == null) return;
    updateTags(
      selectedImage,
      selectedImage.tags.filter((t) => t !== tag),
    );
  }

  function handleToggleDriverVisible(checked: boolean): void {
    if (selectedImage == null) return;
    setDriverVisiblePending(checked);
  }

  function confirmDriverVisible(): void {
    if (selectedImage == null || driverVisiblePending == null) return;
    updateMutation.mutate({
      imageId: selectedImage.id,
      body: { isDriverVisible: driverVisiblePending },
    });
    setDriverVisiblePending(null);
  }

  function handleSetMain(): void {
    if (selectedImage == null) return;
    setMainMutation.mutate(selectedImage.id);
  }

  const getDownloadUrl = useCallback(
    async (file: ViewerFile): Promise<string> => {
      const { downloadUrl } = await api.get<{ downloadUrl: string }>(
        `/v1/stations/${stationId}/images/${String(file.id)}/download-url`,
      );
      return downloadUrl;
    },
    [stationId],
  );

  const viewerFiles: ViewerFile[] = images.map((img) => ({
    id: img.id,
    fileName: img.fileName,
    fileSize: img.fileSize,
    contentType: img.contentType,
  }));

  if (isLoading || isError) {
    return (
      <TabPanel
        title={t('stations.images')}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  // Empty state
  if (images.length === 0 && !uploading) {
    return (
      <TabPanel title={t('stations.images')}>
        <EmptyState
          icon={ImageIcon}
          title={t('stations.noImages')}
          description={`${t('stations.noImagesDescription')} ${t('stations.imageFormats')}`}
          action={
            <UploadButton
              access="stations:write"
              variant="default"
              label={t('stations.uploadImages')}
              onClick={() => {
                storage.guard(() => {
                  fileInputRef.current?.click();
                });
              }}
            />
          }
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={STATION_IMAGE_ACCEPT}
          className="hidden"
          onChange={(e) => {
            if (e.target.files != null && e.target.files.length > 0) {
              void handleUpload(e.target.files);
            }
          }}
        />
        {storage.dialog}
      </TabPanel>
    );
  }

  return (
    <TabPanel
      title={t('stations.images')}
      description={t('stations.imageFormats')}
      bodyClassName="grid gap-6"
      actions={
        <div className="flex items-center gap-2">
          {uploading && uploadProgress != null && (
            <ProgressLine>
              {t('stations.uploading', {
                name: uploadProgress.name,
                current: uploadProgress.current,
                total: uploadProgress.total,
              })}
            </ProgressLine>
          )}
          <UploadButton
            access="stations:write"
            variant="default"
            label={t('stations.uploadImages')}
            disabled={uploading}
            onClick={() => {
              storage.guard(() => {
                fileInputRef.current?.click();
              });
            }}
          />
        </div>
      }
    >
      {/* Carousel area */}
      <div className="grid gap-4">
        {/* Main image */}
        <div className="relative flex items-center justify-center min-h-[300px] rounded-lg bg-muted">
          {choosing ? (
            <EmptyState>{t('stations.chooseImage')}</EmptyState>
          ) : mainImageLoading ? (
            <Spinner className="h-8 w-8" />
          ) : mainImageUrl != null ? (
            <button
              type="button"
              className="w-full"
              onClick={() => {
                setViewerOpen(true);
              }}
            >
              <img
                src={mainImageUrl}
                alt={selectedImage?.fileName ?? ''}
                className="max-h-[300px] md:max-h-[400px] w-full object-contain rounded-lg cursor-pointer"
              />
            </button>
          ) : (
            <ImageIcon className="h-12 w-12 text-muted-foreground" />
          )}

          {/* Navigation arrows */}
          {images.length > 1 && !choosing && (
            <>
              <PrevNextButtons
                variant="overlay"
                prevLabel={t('common.prev')}
                nextLabel={t('common.next')}
                prevDisabled={selectedIndex === 0}
                nextDisabled={selectedIndex === images.length - 1}
                onPrev={() => {
                  selectIndex(selectedIndex - 1);
                }}
                onNext={() => {
                  selectIndex(selectedIndex + 1);
                }}
              />
            </>
          )}
        </div>

        {/* Thumbnail strip */}
        {(images.length > 1 || choosing) && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {images.map((image, index) => (
              <button
                key={image.id}
                type="button"
                className={`shrink-0 h-16 w-16 rounded-md overflow-hidden border-2 transition-colors ${
                  index === selectedIndex && !choosing
                    ? 'ring-2 ring-primary border-primary'
                    : 'border-transparent hover:border-border'
                }`}
                onClick={() => {
                  selectIndex(index);
                }}
              >
                {thumbnailUrls.has(image.id) ? (
                  <img
                    src={thumbnailUrls.get(image.id)}
                    alt={image.fileName}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="h-full w-full flex items-center justify-center bg-muted">
                    <Spinner className="h-3 w-3" />
                  </div>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Metadata panel */}
      {selectedImage != null && (
        <div className="grid gap-4">
          {/* Caption */}
          <FormField id="img-caption" label={t('stations.caption')}>
            <Input
              id="img-caption"
              value={captionValue}
              onChange={(e) => {
                setCaption({ caption: e.target.value });
              }}
              onBlur={canWrite ? handleCaptionBlur : undefined}
              readOnly={!canWrite}
              placeholder={t('stations.captionPlaceholder')}
            />
          </FormField>

          {/* Tags */}
          <FormField id="img-tags" label={t('stations.tags')} as="custom">
            <div className="flex flex-wrap gap-1.5">
              {selectedImage.tags.map((tag) =>
                canWrite ? (
                  <RemovableChip
                    key={tag}
                    removeLabel={t('stations.removeTag', { tag })}
                    onRemove={() => {
                      handleRemoveTag(tag);
                    }}
                  >
                    {tag}
                  </RemovableChip>
                ) : (
                  <Badge key={tag} variant="secondary">
                    {tag}
                  </Badge>
                ),
              )}
            </div>
            {canWrite && (
              <Input
                id="img-tags"
                value={newTag}
                onChange={(e) => {
                  setNewTag(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag();
                  }
                }}
                placeholder={t('stations.tagPlaceholder')}
              />
            )}
          </FormField>

          {/* Driver visible toggle */}
          <div className="flex items-center gap-3">
            <Toggle
              id="img-driver-visible"
              checked={selectedImage.isDriverVisible}
              disabled={!canWrite}
              onCheckedChange={canWrite ? handleToggleDriverVisible : undefined}
            />
            <Label htmlFor="img-driver-visible">{t('stations.driverVisible')}</Label>
          </div>

          {/* Main image + Delete */}
          <div className="flex items-center gap-2">
            {selectedImage.isMainImage ? (
              <Badge variant="default" className="gap-1">
                <Star className="h-3 w-3" />
                {t('stations.mainImage')}
              </Badge>
            ) : (
              <MakeDefaultButton
                access="stations:write"
                label={t('stations.setAsMain')}
                onClick={handleSetMain}
              />
            )}
            <RemoveIconButton
              access="stations:write"
              title={t('stations.deleteImage')}
              className="ml-auto"
              onClick={() => {
                setDeleteTarget(selectedImage);
              }}
            />
          </div>
        </div>
      )}

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={STATION_IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          if (e.target.files != null && e.target.files.length > 0) {
            void handleUpload(e.target.files);
          }
        }}
      />

      {/* Delete confirm dialog */}
      <ConfirmDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t('stations.deleteImage')}
        description={t('stations.confirmDeleteImage')}
        confirmLabel={t('stations.deleteImage')}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (deleteTarget != null) {
            deleteMutation.mutate(deleteTarget.id);
          }
        }}
      />

      {/* Driver visible confirm dialog */}
      <ConfirmDialog
        open={driverVisiblePending != null}
        onOpenChange={(open) => {
          if (!open) setDriverVisiblePending(null);
        }}
        title={t('stations.driverVisible')}
        description={
          driverVisiblePending === true
            ? t('stations.confirmDriverVisibleOn')
            : t('stations.confirmDriverVisibleOff')
        }
        confirmLabel={t('common.confirm')}
        onConfirm={confirmDriverVisible}
      />

      {/* File viewer dialog */}
      {viewerOpen && (
        <FileViewerDialog
          files={viewerFiles}
          currentIndex={selectedIndex}
          onClose={() => {
            setViewerOpen(false);
          }}
          onNavigate={(index) => {
            selectIndex(index);
          }}
          getDownloadUrl={getDownloadUrl}
        />
      )}
      {storage.dialog}
    </TabPanel>
  );
}
