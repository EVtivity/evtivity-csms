// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Shuffle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useStorageGuard } from '@/components/StorageUnavailableDialog';
import { DriverAvatar } from '@/components/account/DriverAvatar';
import { api, getApiErrorCode } from '@/lib/api';
import { usePortalFeatures, PORTAL_FEATURES_QUERY_KEY } from '@/hooks/use-portal-features';
import { getErrorMessage } from '@/lib/error-message';
import { RemoveButton } from '@/components/remove-button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import {
  AVATAR_QUERY_KEY,
  uploadAvatarImage,
  useDriverAvatar,
  type DriverAvatar as Avatar,
} from '@/lib/avatar';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { CancelButton } from '@/components/cancel-button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { UploadButton } from '@/components/upload-button';
import { Label } from '@/components/ui/label';
import { SaveError } from '@/components/ui/field-error';
import { ColorSwatch } from '@/components/ui/color-swatch';
import { FileInput } from '@/components/ui/file-input';

type AvatarLib = typeof import('@evtivity/lib/account-avatar');
type Generated = Extract<Avatar, { kind: 'generated' }>;

/** A generated avatar as the API takes it. */
export type GeneratedAvatarChoice = Pick<Generated, 'style' | 'seed' | 'options'>;

/** The avatar module (DiceBear and the shared rules), loaded on demand out of the first bundle. */
function useAvatarLib(): AvatarLib | null {
  const [lib, setLib] = useState<AvatarLib | null>(null);
  useEffect(() => {
    let active = true;
    void import('@evtivity/lib/account-avatar').then((mod) => {
      if (active) setLib(mod);
    });
    return () => {
      active = false;
    };
  }, []);
  return lib;
}

export interface AvatarEditorProps {
  /**
   * The saved avatar (live) or the current choice (deferred): the editor starts from it.
   * Live and undefined: not loaded yet, the editor waits for it.
   */
  current: Avatar | null | undefined;
  firstName: string | null | undefined;
  lastName: string | null | undefined;
  /**
   * live: saves through the portal avatar API (generator, upload, remove).
   * deferred: no request; Save and Remove hand the choice to `onChoose` (generator only),
   * for the registration form, which sends it with the new account.
   */
  mode: 'live' | 'deferred';
  /** Deferred mode: the chosen avatar, or null when the choice is removed. */
  onChoose?: (avatar: GeneratedAvatarChoice | null) => void;
  /** Called after a save, an upload, a removal or Cancel. */
  onDone: () => void;
}

/**
 * The portal avatar editor: a DiceBear Avataaars builder (option dropdowns
 * with None, colors, Random) or, in live mode with file storage, a photo
 * upload (JPEG, PNG or WebP smaller than 1 MB, checked here before any
 * request), and Remove. The rules come from `@evtivity/lib/account-avatar`.
 */
export function AvatarEditor({
  current,
  firstName,
  lastName,
  mode,
  onChoose,
  onDone,
}: AvatarEditorProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const lib = useAvatarLib();
  const live = mode === 'live';
  const { data: features } = usePortalFeatures({ enabled: live });
  const uploadEnabled = live && features?.avatarUploadEnabled === true;

  const [tab, setTab] = useState<'create' | 'upload'>('create');
  const [edited, setEdited] = useState<Generated | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const storage = useStorageGuard();

  // The saved avatar is not known yet (null is known: the driver has none). A start now
  // would offer a random avatar, and Save would replace the saved one.
  const waiting = live && current === undefined;
  const saved = useDriverAvatar(waiting);

  // Before the first edit the saved generated avatar as it is now, else a random one (also for
  // one off the allow-list).
  const start = useMemo(
    (): Generated | null =>
      lib == null || waiting
        ? null
        : { kind: 'generated', updatedAt: null, ...lib.editableGeneratedAvatar(current) },
    [lib, current, waiting],
  );
  const draft = edited ?? start;

  function stored(avatar: Avatar | null): void {
    queryClient.setQueryData(AVATAR_QUERY_KEY, avatar);
    void queryClient.invalidateQueries({ queryKey: AVATAR_QUERY_KEY });
  }

  async function run(action: () => Promise<Avatar | null>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      stored(await action());
      onDone();
      return true;
    } catch (err) {
      if (storage.handleUploadError(err)) {
        // Storage went away after the features read: hide the upload again.
        void queryClient.invalidateQueries({ queryKey: PORTAL_FEATURES_QUERY_KEY });
      } else {
        // The API speaks of an attachment when it cannot read the picture.
        setError(
          getApiErrorCode(err) === 'AI_ATTACHMENT_REJECTED'
            ? t('account.avatarUnreadable')
            : getErrorMessage(err, t, 'account.avatarSaveFailed'),
        );
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  function setOption(key: string, value: string | number): void {
    setEdited((e) => {
      const d = e ?? start;
      return d == null ? d : { ...d, options: { ...d.options, [key]: value } };
    });
  }

  /** A dropdown pick: None stores the component's probability 0, a variant stores 100. */
  function selectVariant(key: string, value: string): void {
    if (lib == null) return;
    setEdited((e) => {
      const d = e ?? start;
      return d == null
        ? d
        : { ...d, options: lib.withAvatarVariantSelection(d.options, key, value) };
    });
  }

  function save(): void {
    if (draft == null) return;
    const choice = { style: draft.style, seed: draft.seed, options: draft.options };
    if (!live) {
      onChoose?.(choice);
      onDone();
      return;
    }
    void run(async () => {
      const res = await api.put<{ avatar: Avatar | null }>('/v1/portal/driver/avatar', choice);
      return res.avatar;
    });
  }

  async function onFile(file: File): Promise<void> {
    if (lib == null) return;
    const problem = lib.avatarFileProblem(file);
    if (problem != null) {
      setError(t(problem === 'too_large' ? 'account.avatarTooLarge' : 'account.avatarWrongType'));
      return;
    }
    if (!(await lib.avatarFileReadable(file))) {
      setError(t('account.avatarUnreadable'));
      return;
    }
    await run(() => uploadAvatarImage(file));
  }

  function remove(): Promise<boolean> | undefined {
    if (!live) {
      onChoose?.(null);
      onDone();
      return undefined;
    }
    return run(async () => {
      await api.delete('/v1/portal/driver/avatar');
      return null;
    });
  }

  const preview: Avatar | null | undefined = tab === 'create' ? draft : current;
  const choices = lib?.avatarOptionChoices() ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-col items-center gap-3">
        <DriverAvatar
          avatar={preview}
          firstName={firstName}
          lastName={lastName}
          size="lg"
          className="h-28 w-28 text-4xl"
        />
        {uploadEnabled && (
          <SegmentedControl
            aria-label={t('account.avatarSource')}
            value={tab}
            onValueChange={(m) => {
              setTab(m);
              setError(null);
            }}
            options={[
              { value: 'create', label: t('account.avatarCreate') },
              { value: 'upload', label: t('account.avatarUpload') },
            ]}
          />
        )}
      </div>

      {tab === 'create' &&
        (waiting && saved.isLoadingError ? (
          <ErrorState
            onRetry={() => {
              void saved.refetch();
            }}
          />
        ) : lib == null || draft == null ? (
          <LoadingState />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 items-start">
              {choices
                .filter((c) => c.kind === 'enum')
                .map((choice) => (
                  <Label key={choice.key} className="space-y-1">
                    <span>{t(`account.avatarOptions.${choice.key}`)}</span>
                    <Select
                      value={lib.avatarVariantSelection(draft.options, choice.key)}
                      onChange={(e) => {
                        selectVariant(choice.key, e.target.value);
                      }}
                    >
                      {lib.avatarVariantHasNone(choice.key) && (
                        <option value={lib.AVATAR_NONE_VALUE}>
                          {t(`account.avatarNone.${choice.key}`)}
                        </option>
                      )}
                      {choice.values.map((value) => (
                        <option key={value} value={value}>
                          {choice.key === 'flip'
                            ? t(`account.avatarValues.${value}`)
                            : lib.humanizeAvatarValue(value)}
                        </option>
                      ))}
                    </Select>
                  </Label>
                ))}
            </div>

            {choices
              .filter((c) => c.kind === 'color' && lib.avatarColorShown(draft.options, c.key))
              .map((choice) => (
                <fieldset key={choice.key} className="space-y-1">
                  <legend className="text-sm font-medium">
                    {t(`account.avatarOptions.${choice.key}`)}
                  </legend>
                  <div className="flex flex-wrap gap-2" role="radiogroup">
                    {choice.values.map((color) => {
                      const selected = draft.options[choice.key] === color;
                      return (
                        <ColorSwatch
                          key={color}
                          color={color}
                          selected={selected}
                          onSelect={() => {
                            setOption(choice.key, color);
                          }}
                        />
                      );
                    })}
                  </div>
                </fieldset>
              ))}
          </div>
        ))}

      {tab === 'upload' && uploadEnabled && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t('account.avatarUploadHint')}</p>
          <FileInput
            ref={fileInput}
            accept={lib?.AVATAR_MIME_TYPES.join(',')}
            testId="avatar-file"
            onFile={(file) => {
              void onFile(file);
            }}
          />
          <UploadButton
            variant="default"
            fullWidth
            label={t('account.avatarChooseImage')}
            pending={busy}
            disabled={lib == null}
            onClick={() => {
              storage.guard(uploadEnabled, () => fileInput.current?.click());
            }}
          />
        </div>
      )}

      {error != null && <SaveError>{error}</SaveError>}

      {/*
        The dialog footer: stacked full width on phones with Save on top (the
        CSMS DialogFooter order); from sm one row, Remove set apart on the left
        and Random, Cancel, Save on the right.
      */}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {current != null && (
          <RemoveButton
            variant="outline"
            className="sm:mr-auto"
            label={t('account.avatarRemove')}
            disabled={busy}
            onClick={() => {
              if (live) setRemoveOpen(true);
              else void remove();
            }}
          />
        )}
        <CancelButton className="sm:order-2" disabled={busy} onClick={onDone} />
        {tab === 'create' && lib != null && draft != null && (
          <>
            <Button
              type="button"
              variant="outline"
              className="sm:order-1"
              disabled={busy}
              onClick={() => {
                setEdited({ kind: 'generated', updatedAt: null, ...lib.randomGeneratedAvatar() });
              }}
            >
              <Shuffle className="mr-2 h-4 w-4" />
              {t('account.avatarRandom')}
            </Button>
            <Button type="button" disabled={busy} onClick={save} className="relative sm:order-3">
              <ButtonPendingLabel pending={busy}>{t('common.save')}</ButtonPendingLabel>
            </Button>
          </>
        )}
      </div>

      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={t('account.avatarRemoveTitle')}
        description={t('account.avatarRemoveDescription')}
        confirmLabel={t('account.avatarRemove')}
        variant="destructive"
        isPending={busy}
        onConfirm={remove}
      />
      {storage.dialog}
    </div>
  );
}

/** The editor in the portal `Dialog`. */
export function AvatarEditorDialog({
  open,
  title,
  ...editor
}: AvatarEditorProps & { open: boolean; title: string }): React.JSX.Element {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) editor.onDone();
      }}
    >
      <DialogContent scrollable>
        <DialogTitle>{title}</DialogTitle>
        <AvatarEditor {...editor} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * A form field: the avatar with an Edit button that opens the editor. Live in the
 * profile form; deferred on the registration form (the choice goes with the account).
 */
export function AvatarField({
  avatar,
  firstName,
  lastName,
  mode,
  onChoose,
}: {
  avatar: Avatar | null | undefined;
  firstName: string | null | undefined;
  lastName: string | null | undefined;
  mode: 'live' | 'deferred';
  onChoose?: (avatar: GeneratedAvatarChoice | null) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <span className="block text-sm font-medium leading-6">
        {t(mode === 'live' ? 'account.avatar' : 'auth.avatarOptional')}
      </span>
      <div className="flex items-center gap-4">
        <DriverAvatar avatar={avatar} firstName={firstName} lastName={lastName} size="lg" />
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setOpen(true);
          }}
        >
          {t('account.editAvatar')}
        </Button>
      </div>
      <AvatarEditorDialog
        open={open}
        title={t('account.editAvatar')}
        current={avatar}
        firstName={firstName}
        lastName={lastName}
        mode={mode}
        {...(onChoose != null ? { onChoose } : {})}
        onDone={() => {
          setOpen(false);
        }}
      />
    </div>
  );
}
