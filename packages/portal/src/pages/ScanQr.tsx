// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PageHeader } from '@/components/PageHeader';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import QrScanner from 'qr-scanner';
import { AlertCircle, Camera } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field-error';
import { FileInput } from '@/components/ui/file-input';
import { api, ApiError } from '@/lib/api';
import { scanTarget } from '@/lib/scan-target';

type ScanState = 'starting' | 'scanning' | 'denied' | 'noCamera' | 'insecure';

/** The page a scanned code leads to, or null when it is not the code of a charger here. */
async function chargerPage(raw: string): Promise<string | null> {
  const target = scanTarget(raw);
  if (target == null || !target.startsWith('/start/')) return target;
  const stationId = target.slice('/start/'.length).split('?')[0] ?? '';
  try {
    await api.get(`/v1/portal/chargers/${encodeURIComponent(stationId)}`);
  } catch (err) {
    // Any other failure is for the page of the charger, which can try again.
    if (err instanceof ApiError && err.status === 404) return null;
  }
  return target;
}

export function ScanQr(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<ScanState>('starting');
  const [problem, setProblem] = useState<'noQrFound' | 'notACharger' | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (video == null) return;

    // The camera APIs exist only in a secure context (HTTPS or localhost). Over
    // plain HTTP navigator.mediaDevices is undefined and the camera can never
    // open, so surface that as its own message instead of a misleading "no camera".
    if (!window.isSecureContext) {
      setState('insecure');
      return;
    }

    let cancelled = false;
    let lastRead: string | null = null;
    const scanner = new QrScanner(
      video,
      (result) => {
        // The camera reads the same code many times a second: each one is looked up once.
        if (result.data === lastRead) return;
        lastRead = result.data;
        void chargerPage(result.data).then((target) => {
          if (cancelled || lastRead !== result.data) return;
          if (target == null) {
            setProblem('notACharger');
            return;
          }
          scanner.stop();
          void navigate(target);
        });
      },
      { highlightScanRegion: true, highlightCodeOutline: true, preferredCamera: 'environment' },
    );

    // start() surfaces the real getUserMedia error, which distinguishes a denied
    // permission from a device that genuinely has no camera.
    scanner.start().then(
      () => {
        if (!cancelled) setState('scanning');
      },
      (err: unknown) => {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : '';
        setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'noCamera');
      },
    );

    return () => {
      cancelled = true;
      scanner.destroy();
    };
  }, [navigate]);

  // Photo fallback: decode a still image instead of a live stream. A file input
  // with capture="environment" opens the native camera even on an insecure (HTTP)
  // page, and scanImage() never touches getUserMedia, so this works everywhere.
  async function decodePhoto(file: File): Promise<void> {
    setProblem(null);
    try {
      // Drawn from memory: the security header of the portal allows no `blob:` picture.
      const photo = await createImageBitmap(file);
      const result = await QrScanner.scanImage(photo, { returnDetailedScanResult: true });
      const target = await chargerPage(result.data);
      if (target == null) {
        setProblem('notACharger');
        return;
      }
      void navigate(target);
    } catch (err) {
      console.warn('Read a QR code from the photo failed', err);
      setProblem('noQrFound');
    }
  }

  const blocked = state === 'denied' || state === 'noCamera' || state === 'insecure';
  const blockedMessage =
    state === 'denied'
      ? t('scanQr.permissionDenied')
      : state === 'insecure'
        ? t('scanQr.insecureContext')
        : t('scanQr.noCamera');

  return (
    <div className="space-y-4">
      <PageHeader title={t('scanQr.title')} fallbackTo="/" />

      <p className="text-sm text-muted-foreground">{t('scanQr.instruction')}</p>

      <div className="relative aspect-square w-full overflow-hidden rounded-lg border bg-muted">
        <video ref={videoRef} className="h-full w-full object-cover" />
        {blocked && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <AlertCircle className="h-10 w-10 text-destructive" />
            <p className="text-sm font-medium">{blockedMessage}</p>
          </div>
        )}
      </div>

      {problem != null && <FieldError align="center">{t(`scanQr.${problem}`)}</FieldError>}

      <FileInput
        ref={fileInputRef}
        accept="image/*"
        capture="environment"
        onFile={(file) => {
          void decodePhoto(file);
        }}
      />

      <Button
        variant={blocked ? 'default' : 'outline'}
        className="w-full"
        onClick={() => {
          fileInputRef.current?.click();
        }}
      >
        <Camera className="mr-2 h-4 w-4" />
        {t('scanQr.scanPhoto')}
      </Button>

      <Button
        variant="outline"
        className="w-full"
        onClick={() => {
          void navigate('/start');
        }}
      >
        {t('scanQr.searchInstead')}
      </Button>
    </div>
  );
}
