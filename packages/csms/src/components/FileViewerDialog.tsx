// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText } from 'lucide-react';
import { DownloadButton } from '@/components/download-button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { formatFileSize } from '@/lib/formatting';
import { getErrorMessage } from '@/lib/error-message';
import { ErrorState } from '@/components/ui/content-state';
import { LoadingLogo } from '@/components/loading-logo';
import { PrevNextButtons } from '@/components/ui/prev-next-buttons';

export { formatFileSize };

export const IMAGE_CONTENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

export interface ViewerFile {
  id: number;
  fileName: string;
  fileSize: number;
  contentType: string;
}

interface FileViewerDialogProps {
  files: ViewerFile[];
  currentIndex: number;
  onClose: () => void;
  onNavigate: (index: number) => void;
  /** Rejects with the reason when the file cannot be read: the dialog shows it with Retry. */
  getDownloadUrl: (file: ViewerFile) => Promise<string>;
}

export function FileViewerDialog({
  files,
  currentIndex,
  onClose,
  onNavigate,
  getDownloadUrl,
}: FileViewerDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  const file = files[currentIndex];
  const isImage = file != null && IMAGE_CONTENT_TYPES.has(file.contentType);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < files.length - 1;

  useEffect(() => {
    if (file == null) return;
    setLoading(true);
    setDownloadUrl(null);
    setFailure(null);
    // The answer for a file the viewer left no longer counts.
    let current = true;
    getDownloadUrl(file)
      .then((url) => {
        if (current) setDownloadUrl(url);
      })
      .catch((err: unknown) => {
        if (current) setFailure(err);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [file, getDownloadUrl, attempt]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && hasPrev) {
        onNavigate(currentIndex - 1);
      } else if (e.key === 'ArrowRight' && hasNext) {
        onNavigate(currentIndex + 1);
      }
    },
    [currentIndex, hasPrev, hasNext, onNavigate],
  );

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleKeyDown]);

  if (file == null) return <></>;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className={isImage ? 'max-w-4xl' : 'max-w-lg'}>
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between pr-8">
            <span className="truncate">{file.fileName}</span>
            <span className="shrink-0 text-sm font-normal text-muted-foreground ml-2">
              {formatFileSize(file.fileSize)}
              {files.length > 1 && (
                <span className="ml-2">
                  {t('supportCases.ofCount', {
                    current: currentIndex + 1,
                    total: files.length,
                  })}
                </span>
              )}
            </span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex items-center justify-center min-h-[200px]">
          {loading ? (
            <LoadingLogo size="inline" />
          ) : failure != null ? (
            <ErrorState
              message={getErrorMessage(failure, t, 'supportCases.downloadFailed')}
              onRetry={() => {
                setAttempt((n) => n + 1);
              }}
            />
          ) : isImage && downloadUrl != null ? (
            <img
              src={downloadUrl}
              alt={file.fileName}
              onError={() => {
                // The link works, the file behind it does not load.
                setDownloadUrl(null);
                setFailure(new Error(t('supportCases.downloadFailed')));
              }}
              className="max-h-[60vh] object-contain rounded-md"
            />
          ) : (
            <div className="flex flex-col items-center gap-4 py-8">
              <FileText className="h-12 w-12 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                {t('supportCases.previewNotAvailable')}
              </p>
              {downloadUrl != null && (
                <DownloadButton
                  label={t('common.download')}
                  onClick={() => {
                    window.open(downloadUrl, '_blank', 'noopener,noreferrer');
                  }}
                />
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <PrevNextButtons
            className="mr-auto"
            prevLabel={t('common.prev')}
            nextLabel={t('common.next')}
            prevDisabled={!hasPrev}
            nextDisabled={!hasNext}
            onPrev={() => {
              onNavigate(currentIndex - 1);
            }}
            onNext={() => {
              onNavigate(currentIndex + 1);
            }}
          />
          {downloadUrl != null && (
            <DownloadButton
              label={t('common.download')}
              onClick={() => {
                window.open(downloadUrl, '_blank', 'noopener,noreferrer');
              }}
            />
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
