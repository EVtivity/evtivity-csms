// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { LetterheadRemovedKind } from '@evtivity/lib/invoice-template-document';
import { LETTERHEAD_MAX_BYTES } from '@evtivity/lib/upload-limits';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sendStorageUpload, type StorageUploadTicket } from '@evtivity/lib/storage-upload';
import { FormField } from '@/components/ui/form-field';
import { UploadButton } from '@/components/upload-button';
import { RemoveButton } from '@/components/remove-button';
import { ApiError, api, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { InfoNote } from '@/components/ui/info-note';

const REASONS = [
  'not_uploaded',
  'not_a_pdf',
  'encrypted',
  'too_many_pages',
  'unreadable',
  'not_a4',
  'active_content',
  'not_own_upload',
  'too_large',
] as const;
type Reason = (typeof REASONS)[number];

interface Props {
  letterheadSha256: string | null;
  onChange: (sha256: string | null) => void;
  disabled?: boolean;
}

/** Why an upload was refused, from the reply's code and `details.reason`. */
function refusalReason(err: unknown): Reason | null {
  const code = getApiErrorCode(err);
  if (code === 'INVOICE_LETTERHEAD_TOO_LARGE') return 'too_large';
  if (code !== 'INVOICE_LETTERHEAD_REJECTED' || !(err instanceof ApiError)) return null;
  const details = (err.body as { details?: { reason?: unknown } } | null)?.details;
  const reason = details?.reason;
  return typeof reason === 'string' && (REASONS as readonly string[]).includes(reason)
    ? (reason as Reason)
    : 'unreadable';
}

/**
 * The template letterhead: one PDF of one or two A4 pages, uploaded into
 * quarantine, checked and cleaned by the server, then named in the next save. A note says
 * what the cleaning took out of the file.
 */
export function LetterheadField({
  letterheadSha256,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<LetterheadRemovedKind[]>([]);
  const [noStorage, setNoStorage] = useState(false);

  const refusedText = (reason: Reason): string =>
    t('invoiceTemplates.letterheadRefused', {
      reason: t(`invoiceTemplates.letterheadReasons.${reason}`),
    });

  async function upload(file: File): Promise<void> {
    setError(null);
    setRemoved([]);
    if (file.size > LETTERHEAD_MAX_BYTES) {
      setError(refusedText('too_large'));
      return;
    }
    setPending(true);
    try {
      const ticket = await api.post<StorageUploadTicket & { s3Key: string }>(
        '/v1/invoice-templates/letterheads/upload-url',
        { contentType: 'application/pdf', fileSize: file.size },
      );
      const sent = await sendStorageUpload(ticket, file);
      if (!sent.ok) {
        setError(refusedText('not_uploaded'));
        return;
      }
      const stored = await api.post<{ sha256: string; removed: LetterheadRemovedKind[] }>(
        '/v1/invoice-templates/letterheads/confirm',
        {
          s3Key: ticket.s3Key,
        },
      );
      setRemoved(stored.removed);
      onChange(stored.sha256);
    } catch (err) {
      if (getApiErrorCode(err) === 'STORAGE_NOT_CONFIGURED') {
        setNoStorage(true);
        return;
      }
      const reason = refusalReason(err);
      setError(
        // Storage that cannot be reached (`TypeError`) took no file either.
        reason != null || !(err instanceof ApiError)
          ? refusedText(reason ?? 'not_uploaded')
          : getErrorMessage(err, t),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <FormField
      id="invoice-letterhead-file"
      label={t('invoiceTemplates.letterhead')}
      as="custom"
      help={t('invoiceTemplates.letterheadHelp')}
      error={error != null ? error : undefined}
    >
      <p className="text-sm">
        {letterheadSha256 != null
          ? t('invoiceTemplates.letterheadSet')
          : t('invoiceTemplates.letterheadNone')}
      </p>
      <input
        ref={input}
        id="invoice-letterhead-file"
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file != null) void upload(file);
        }}
      />
      <div className="flex flex-wrap gap-2">
        <UploadButton
          access="settings.invoiceTemplates:write"
          label={t('invoiceTemplates.letterheadUpload')}
          pending={pending}
          disabled={disabled || noStorage}
          onClick={() => input.current?.click()}
        />
        {letterheadSha256 != null && (
          <RemoveButton
            access="local"
            label={t('invoiceTemplates.letterheadRemove')}
            disabled={disabled || pending}
            onClick={() => {
              setRemoved([]);
              onChange(null);
            }}
          />
        )}
      </div>
      {removed.length > 0 && (
        <InfoNote tone="warning" role="status">
          {t('invoiceTemplates.letterheadRemoved.note', {
            kinds: removed
              .map((kind) => t(`invoiceTemplates.letterheadRemoved.kinds.${kind}`))
              .join(', '),
          })}
        </InfoNote>
      )}
      {noStorage && (
        <InfoNote tone="warning">{t('invoiceTemplates.letterheadStorageMissing')}</InfoNote>
      )}
    </FormField>
  );
}
