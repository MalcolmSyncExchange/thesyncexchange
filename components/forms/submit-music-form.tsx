"use client";

import { useAnalytics } from "@/components/analytics/provider";
import { submissionTracker } from "@/lib/analytics/triggers";

import { zodResolver } from "@hookform/resolvers/zod";
import type { BaseSyntheticEvent, FormEvent, InputHTMLAttributes, ReactNode, RefObject } from "react";
import { forwardRef, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft, AudioLines, ListMusic, Plus, Tags, UsersRound } from "lucide-react";
import type { FieldError, FieldErrors, FieldErrorsImpl, Merge } from "react-hook-form";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { useRouter } from "next/navigation";

import { ArtistInfo } from "@/components/artist/artist-info";
import { ArtistPageHeading } from "@/components/artist/artist-page-heading";
import { EditTrackAudio } from "@/components/artist/tracks/edit-track-audio";
import type { EditTrackMedia } from "@/components/artist/tracks/edit-track-media-data";
import { Button } from "@/components/ui/button";
import { DomainStatus } from "@/components/ui/domain-status";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { env } from "@/lib/env";
import type { StorageAssetRef } from "@/lib/storage";
import {
  assetRules,
  rightsHolderRoleValues,
  trackSubmissionFieldRules,
  trackSubmissionClientSchema,
  type TrackSubmissionValues,
  validateAssetFile
} from "@/lib/validation/track-submission";
import {
  submitTrackAction,
  type SubmitTrackState,
  updateTrackAction
} from "@/services/tracks/actions";
import { deleteTrackAssets, uploadTrackAsset } from "@/services/tracks/uploads";
import type { Track } from "@/types/models";

const defaultValues: TrackSubmissionValues = {
  title: "",
  description: "",
  genre: "Electronic",
  subgenre: "",
  moods: "",
  bpm: 120,
  key: "Am",
  duration: 180,
  instrumental: false,
  vocals: true,
  explicit: false,
  lyrics: "",
  releaseYear: 2026,
  priceDigital: 1200,
  priceBroadcast: 4800,
  priceExclusive: 18000,
  saveMode: "draft",
  rightsHolders: [
    { name: "Primary Writer", email: "writer@example.com", roleType: "writer", ownershipPercent: 50 },
    { name: "Publisher", email: "publisher@example.com", roleType: "publisher", ownershipPercent: 50 }
  ]
};

type FormFeedback = SubmitTrackState & { focus?: "field" | "summary" };

const editorSections = [
  { id: "track-details", label: "Track Details", icon: ListMusic },
  { id: "track-assets", label: "Audio & Artwork", icon: AudioLines },
  { id: "track-rights", label: "Rights Holders & Splits", icon: UsersRound },
  { id: "track-pricing", label: "License Pricing", icon: Tags },
] as const;

const submitTrackInitialState: FormFeedback = {
  success: false
};

const rightsHolderRoleLabels: Record<(typeof rightsHolderRoleValues)[number], string> = {
  writer: "Writer",
  producer: "Producer",
  publisher: "Publisher",
  owner: "Master Owner",
  other: "Other"
};

interface SubmitDiagnostics {
  mounted: boolean;
  buttonClicks: number;
  nativeSubmits: number;
  validSubmits: number;
  invalidSubmits: number;
  assetValidations: number;
  assetValidationDetails: string;
  nextAssetErrors: string;
  nextAssetErrorKeys: string;
  firstAssetError: string;
  assetErrorBranchEntered: boolean;
  afterAssetErrorBranch: boolean;
  uploadStarted: boolean;
  coverArt: boolean;
  audioFile: boolean;
  previewFile: boolean;
  waveformFile: boolean;
  lastStep: string;
  formErrors: string;
  buttonState: {
    insideForm: boolean;
    disabled: boolean;
    type: string;
    value: string;
    pointerEvents: string;
    coveredBy: string;
    nestedForms: number;
  };
}

type SubmitDiagnosticsPatch = Partial<SubmitDiagnostics> | ((current: SubmitDiagnostics) => Partial<SubmitDiagnostics>);

const initialSubmitDiagnostics: SubmitDiagnostics = {
  mounted: false,
  buttonClicks: 0,
  nativeSubmits: 0,
  validSubmits: 0,
  invalidSubmits: 0,
  assetValidations: 0,
  assetValidationDetails: "{}",
  nextAssetErrors: "{}",
  nextAssetErrorKeys: "[]",
  firstAssetError: "",
  assetErrorBranchEntered: false,
  afterAssetErrorBranch: false,
  uploadStarted: false,
  coverArt: false,
  audioFile: false,
  previewFile: false,
  waveformFile: false,
  lastStep: "server-rendered",
  formErrors: "{}",
  buttonState: {
    insideForm: false,
    disabled: false,
    type: "",
    value: "",
    pointerEvents: "",
    coveredBy: "",
    nestedForms: 0
  }
};

export function SubmitMusicForm({
  mode = "create",
  track,
  submitDebugEnabled = false,
  editMedia,
}: {
  mode?: "create" | "edit";
  track?: Track;
  submitDebugEnabled?: boolean;
  editMedia?: EditTrackMedia;
}) {
  const router = useRouter();
  const capture = useAnalytics();
  const analytics = useMemo(() => submissionTracker(capture, mode === "create" ? "submission_create" : "submission_edit"), [capture, mode]);
  const [state, setState] = useState<FormFeedback>(submitTrackInitialState);
  const editing = mode === "edit";
  const formRef = useRef<HTMLFormElement | null>(null);
  const feedbackRef = useRef<HTMLDivElement | null>(null);
  const [diagnostics, setDiagnostics] = useState<SubmitDiagnostics>(initialSubmitDiagnostics);
  const [submitMode, setSubmitMode] = useState<"draft" | "publish">("draft");
  const [assetErrors, setAssetErrors] = useState<Record<string, string>>({});
  const [assetNames, setAssetNames] = useState<{ coverArt?: string; audioFile?: string; previewFile?: string; waveformFile?: string }>({});
  const [mediaRequestPending, setMediaRequestPending] = useState(false);
  const [artworkFile, setArtworkFile] = useState<File | null>(null);
  const [isPending, startTransition] = useTransition();
  const coverArtInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const previewInputRef = useRef<HTMLInputElement | null>(null);
  const waveformInputRef = useRef<HTMLInputElement | null>(null);
  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isDirty }
  } = useForm<TrackSubmissionValues>({
    resolver: zodResolver(trackSubmissionClientSchema),
    defaultValues: track ? buildInitialValues(track) : defaultValues
  });
  const { fields, append, remove } = useFieldArray({ control, name: "rightsHolders" });
  const rightsHolders = useWatch({ control, name: "rightsHolders" });
  const splitTotal = rightsHolders.reduce((sum, holder) => sum + Number(holder.ownershipPercent || 0), 0);
  const rightsHolderErrors = Array.isArray(errors.rightsHolders) ? errors.rightsHolders : [];
  const rightsHolderRootError = getErrorMessage(errors.rightsHolders) ?? getErrorMessage(errors.rightsHolders?.root);
  const coverArtRequired = mode === "create" && !track?.cover_art_path && !track?.cover_art_url;
  const audioFileRequired = mode === "create" && !track?.audio_file_path && !track?.audio_file_url;
  const previewFileRequired = mode === "create" || !track?.preview_file_path;
  const audioWorkspaceHref = editMedia?.kind !== "legacy" && editMedia?.submission
    ? `/artist/uploads?draft=${editMedia.submission}`
    : undefined;
  const reviewNeedsSavedClip = editing && !!editMedia && editMedia.kind !== "legacy" && previewFileRequired;
  const hasUnsavedChanges = !state.success && (isDirty || Object.values(assetNames).some(Boolean));

  useEffect(() => {
    if (!editing || !hasUnsavedChanges) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [editing, hasUnsavedChanges]);

  useEffect(() => {
    if (!editing || !state.focus) return;
    const frame = requestAnimationFrame(() => {
      const invalid = state.focus === "field" ? formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-editor-invalid]') : null;
      const disclosure = invalid?.closest("details");
      if (disclosure) disclosure.open = true;
      const target = invalid ?? feedbackRef.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, state]);

  const updateDiagnostics = (lastStep: string, patch: SubmitDiagnosticsPatch = {}) => {
    if (!submitDebugEnabled) {
      return;
    }

    setDiagnostics((current) => {
      const nextPatch = typeof patch === "function" ? patch(current) : patch;

      return {
        ...current,
        ...nextPatch,
        lastStep,
        formErrors: nextPatch.formErrors ?? serializeFormErrors(errors),
        buttonState: inspectPublishButtonState()
      };
    });
  };

  useEffect(() => {
    updateDiagnostics("FORM MOUNTED", {
      mounted: true
    });
    // This effect intentionally runs once to prove production hydration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!state.errors) {
      return;
    }

    const nextAssetErrors: Record<string, string> = {};
    if (state.errors.coverArtPath) nextAssetErrors.coverArt = state.errors.coverArtPath;
    if (state.errors.audioFilePath) nextAssetErrors.audioFile = state.errors.audioFilePath;
    if (state.errors.previewFilePath) nextAssetErrors.previewFile = state.errors.previewFilePath;
    if (state.errors.waveformPath) nextAssetErrors.waveformFile = state.errors.waveformPath;
    if (Object.keys(nextAssetErrors).length > 0) {
      setAssetErrors((current) => ({ ...current, ...nextAssetErrors }));
    }

    Object.entries(state.errors).forEach(([path, message]) => {
      if (["coverArtPath", "audioFilePath", "previewFilePath", "waveformPath"].includes(path)) {
        return;
      }

      setError(path as Parameters<typeof setError>[0], {
        type: "server",
        message
      });
    });
  }, [setError, state.errors]);

  useEffect(() => {
    if (state.success) {
      reset({
        ...(track ? buildInitialValues(track) : defaultValues),
        saveMode: "draft"
      });
      setAssetNames({});
      setAssetErrors({});
      setArtworkFile(null);
      setSubmitMode("draft");
      if (state.redirectTo) {
        router.push(state.redirectTo);
      }
    }
  }, [reset, router, state.redirectTo, state.success, track]);

  const onInvalidSubmit = (formErrors: FieldErrors<TrackSubmissionValues>) => {
    analytics.start();
    capture("funnel_step_failed", { step: "submission", error_code: "validation", retryable: true });
    const firstError = findFirstFormErrorMessage(formErrors);
    updateDiagnostics("onInvalidSubmit", (current) => ({
      invalidSubmits: current.invalidSubmits + 1,
      formErrors: serializeFormErrors(formErrors)
    }));
    setState({
      success: false,
      focus: "field",
      message: firstError || (editing ? "Please correct the highlighted fields." : "Please correct the highlighted fields before publishing.")
    });
  };

  const onValidSubmit = (values: TrackSubmissionValues, event?: BaseSyntheticEvent) => {
    updateDiagnostics("onValidSubmit", (current) => ({
      validSubmits: current.validSubmits + 1
    }));
    const submitter =
      event?.nativeEvent && "submitter" in event.nativeEvent
        ? (event.nativeEvent.submitter as HTMLButtonElement | null)
        : null;
    const nextSubmitMode = submitter?.value === "publish" ? "publish" : "draft";
    setSubmitMode(nextSubmitMode);
    const coverArtFile = coverArtInputRef.current?.files?.[0];
    const audioFile = audioInputRef.current?.files?.[0];
    const previewFile = previewInputRef.current?.files?.[0];
    const waveformFile = waveformInputRef.current?.files?.[0];
    const assetPresence = {
      coverArt: Boolean(coverArtFile),
      audioFile: Boolean(audioFile),
      previewFile: Boolean(previewFile),
      waveformFile: Boolean(waveformFile)
    };
    updateDiagnostics("asset validation start", {
      ...assetPresence,
      assetValidationDetails: serializeAssetValidationDetails({
        coverArt: { file: coverArtFile, rule: assetRules.coverArt, required: mode === "create" && !track?.cover_art_path && !track?.cover_art_url },
        audioFile: { file: audioFile, rule: assetRules.audioFile, required: mode === "create" && !track?.audio_file_path && !track?.audio_file_url },
        previewFile: { file: previewFile, rule: assetRules.previewFile, required: nextSubmitMode === "publish" && !track?.preview_file_path },
        waveformFile: { file: waveformFile, rule: assetRules.waveformFile, required: false }
      })
    });

    const nextAssetErrors: Record<string, string> = {};
    const coverArtError = validateAssetFile(coverArtFile, assetRules.coverArt, mode === "create" && !track?.cover_art_path && !track?.cover_art_url);
    const audioFileError = validateAssetFile(audioFile, assetRules.audioFile, mode === "create" && !track?.audio_file_path && !track?.audio_file_url);
    const previewFileError = validateAssetFile(
      previewFile,
      assetRules.previewFile,
      nextSubmitMode === "publish" && !track?.preview_file_path
    );
    const waveformFileError = validateAssetFile(waveformFile, assetRules.waveformFile, false);

    if (coverArtError) nextAssetErrors.coverArt = coverArtError;
    if (audioFileError) nextAssetErrors.audioFile = audioFileError;
    if (previewFileError) nextAssetErrors.previewFile = previewFileError;
    if (waveformFileError) nextAssetErrors.waveformFile = waveformFileError;
    const nextAssetErrorKeys = Object.keys(nextAssetErrors);
    const firstAssetError = Object.values(nextAssetErrors).find(Boolean) || "";
    updateDiagnostics("asset validation complete", (current) => ({
      assetValidations: current.assetValidations + 1,
      ...assetPresence,
      assetValidationDetails: serializeAssetValidationDetails({
        coverArt: { file: coverArtFile, rule: assetRules.coverArt, required: mode === "create" && !track?.cover_art_path && !track?.cover_art_url, validationError: coverArtError },
        audioFile: { file: audioFile, rule: assetRules.audioFile, required: mode === "create" && !track?.audio_file_path && !track?.audio_file_url, validationError: audioFileError },
        previewFile: { file: previewFile, rule: assetRules.previewFile, required: nextSubmitMode === "publish" && !track?.preview_file_path, validationError: previewFileError },
        waveformFile: { file: waveformFile, rule: assetRules.waveformFile, required: false, validationError: waveformFileError }
      }),
      nextAssetErrors: JSON.stringify(nextAssetErrors),
      nextAssetErrorKeys: JSON.stringify(nextAssetErrorKeys),
      firstAssetError,
      assetErrorBranchEntered: false,
      afterAssetErrorBranch: false,
      uploadStarted: false
    }));

    setAssetErrors(nextAssetErrors);
    if (nextAssetErrorKeys.length > 0) {
      capture("funnel_step_failed", { step: "submission", error_code: "validation", retryable: true });
      updateDiagnostics("asset validation blocked", {
        nextAssetErrors: JSON.stringify(nextAssetErrors),
        nextAssetErrorKeys: JSON.stringify(nextAssetErrorKeys),
        firstAssetError,
        assetErrorBranchEntered: true,
        afterAssetErrorBranch: false,
        uploadStarted: false
      });
      setState({
        success: false,
        focus: "field",
        message: firstAssetError || (editing ? "Please attach the required files before sending the track for review." : "Please attach the required files before publishing.")
      });
      if (!editing) focusFirstAssetError(nextAssetErrors, {
        coverArt: coverArtInputRef,
        audioFile: audioInputRef,
        previewFile: previewInputRef,
        waveformFile: waveformInputRef
      });
      return;
    }
    updateDiagnostics("starting uploads", {
      nextAssetErrors: JSON.stringify(nextAssetErrors),
      nextAssetErrorKeys: JSON.stringify(nextAssetErrorKeys),
      firstAssetError: "",
      assetErrorBranchEntered: false,
      afterAssetErrorBranch: true,
      uploadStarted: true
    });

    const formData = new FormData();
    formData.set("analyticsSubmissionAttempt", analytics.start());
    formData.set("title", values.title);
    formData.set("description", values.description);
    formData.set("genre", values.genre);
    formData.set("subgenre", values.subgenre);
    formData.set("moods", values.moods);
    formData.set("bpm", String(values.bpm));
    formData.set("key", values.key);
    formData.set("duration", String(values.duration));
    formData.set("releaseYear", String(values.releaseYear));
    formData.set("lyrics", values.lyrics || "");
    formData.set("priceDigital", String(values.priceDigital));
    formData.set("priceBroadcast", String(values.priceBroadcast));
    formData.set("priceExclusive", String(values.priceExclusive));
    formData.set("rightsHolders", JSON.stringify(values.rightsHolders));
    formData.set("saveMode", nextSubmitMode);

    if (values.instrumental) formData.set("instrumental", "on");
    if (values.vocals) formData.set("vocals", "on");
    if (values.explicit) formData.set("explicit", "on");

    startTransition(async () => {
      const uploadedAssets: StorageAssetRef[] = [];

      try {
        updateDiagnostics("checking upload environment");
        if (!env.supabaseUrl || !env.supabaseAnonKey || env.demoMode) {
          throw new Error("Supabase Storage uploads require demo mode to be off and Supabase credentials to be configured.");
        }
        updateDiagnostics("upload environment ready");

        const assetScope = track?.id || `draft-${crypto.randomUUID()}`;

        if (coverArtFile) {
          updateDiagnostics("requesting cover signed URL");
          const coverArtUpload = await uploadTrackAsset({ file: coverArtFile, kind: "cover-art", scope: assetScope });
          updateDiagnostics("cover upload complete");
          uploadedAssets.push({ bucket: coverArtUpload.bucket, path: coverArtUpload.path });
          formData.set("coverArtPath", coverArtUpload.path);
        } else if (track?.cover_art_path || track?.cover_art_url) {
          formData.set("coverArtPath", track?.cover_art_path || track?.cover_art_url || "");
        }

        if (audioFile) {
          updateDiagnostics("requesting audio signed URL");
          const audioUpload = await uploadTrackAsset({ file: audioFile, kind: "audio", scope: assetScope });
          updateDiagnostics("audio upload complete");
          uploadedAssets.push({ bucket: audioUpload.bucket, path: audioUpload.path });
          formData.set("audioFilePath", audioUpload.path);
        } else if (track?.audio_file_path || track?.audio_file_url) {
          formData.set("audioFilePath", track?.audio_file_path || track?.audio_file_url || "");
        }

        if (previewFile) {
          updateDiagnostics("requesting preview signed URL");
          const previewUpload = await uploadTrackAsset({ file: previewFile, kind: "preview", scope: assetScope });
          updateDiagnostics("preview upload complete");
          uploadedAssets.push({ bucket: previewUpload.bucket, path: previewUpload.path });
          formData.set("previewFilePath", previewUpload.path);
        } else if (track?.preview_file_path) {
          formData.set("previewFilePath", track.preview_file_path);
        } else {
          formData.set("previewFilePath", "");
        }

        if (waveformFile) {
          updateDiagnostics("requesting waveform signed URL");
          const waveformUpload = await uploadTrackAsset({ file: waveformFile, kind: "waveform", scope: assetScope });
          updateDiagnostics("waveform upload complete");
          uploadedAssets.push({ bucket: waveformUpload.bucket, path: waveformUpload.path });
          formData.set("waveformPath", waveformUpload.path);
        } else if (track?.waveform_path || track?.waveform_preview_url) {
          formData.set("waveformPath", track?.waveform_path || track?.waveform_preview_url || "");
        } else {
          formData.set("waveformPath", "");
        }

        formData.set("uploadedAssets", JSON.stringify(uploadedAssets));
        if (mode === "edit" && track) {
          formData.set("trackId", track.id);
          formData.set("existingSlug", track.slug);
        }

        const result =
          mode === "edit" && track
            ? await updateTrackAction(submitTrackInitialState, formData)
            : await submitTrackAction(submitTrackInitialState, formData);
        updateDiagnostics("track action complete");
        if (!result.success) {
          await deleteTrackAssets(uploadedAssets);
        }
        setState(result.success ? result : { ...result, focus: result.errors ? "field" : "summary" });
        if (!result.success) capture("funnel_step_failed", { step: "submission", error_code: "save_failed", retryable: true });
      } catch (error) {
        capture("funnel_step_failed", { step: "submission", error_code: "upload_failed", retryable: true });
        await deleteTrackAssets(uploadedAssets);
        updateDiagnostics("upload error", {
          firstAssetError: error instanceof Error ? error.message : "Asset upload failed."
        });
        setState({
          success: false,
          focus: "summary",
          message: error instanceof Error ? error.message : "Asset upload failed."
        });
      }
    });
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    analytics.start();
    updateDiagnostics("form onSubmit", (current) => ({
      nativeSubmits: current.nativeSubmits + 1
    }));
    if (mediaRequestPending) {
      event.preventDefault();
      return;
    }
    void handleSubmit(onValidSubmit, onInvalidSubmit)(event);
  };

  const confirmLeave = (event: { preventDefault: () => void }) => {
    if (hasUnsavedChanges && !window.confirm("Leave Edit Track and discard your unsaved changes?")) event.preventDefault();
  };

  const editorActions = (position: "top" | "bottom") => (
    <div role="group" aria-label={position === "top" ? "Track editing actions" : "Finish editing"}
      className={editing ? "flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:px-5" : "flex flex-wrap gap-3"}>
      {editing && (
        <div className="min-w-0 flex-1 basis-52">
          <p role={position === "top" ? "status" : undefined} className="text-sm font-semibold">
            {isPending ? (submitMode === "draft" ? "Saving draft…" : "Submitting for review…") : hasUnsavedChanges ? "Unsaved changes" : "No unsaved changes"}
          </p>
          <div className="flex flex-wrap items-center gap-x-1 text-xs leading-5 text-muted-foreground">
            {track?.status === "draft" ? "Buyer publication is a separate step." : "Saving a draft changes the track status to Draft."}
            {position === "top" && <ArtistInfo label="About track review" compact>Submit for Review requires a Buyer preview and changes the track status to Pending review. Buyer publication is handled separately.</ArtistInfo>}
          </div>
        </div>
      )}
      <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
        <Button type="submit" size={editing ? "lg" : "default"} value="draft" disabled={isPending || mediaRequestPending}
          aria-describedby={mediaRequestPending ? `edit-staged-media-${position}` : undefined}
          className={editing ? "whitespace-normal px-3 leading-tight" : undefined}>
          {isPending && submitMode === "draft" ? "Saving…" : editing ? "Save draft" : "Save Draft"}
        </Button>
        <Button type="submit" size={editing ? "lg" : "default"} value="publish" variant="outline" disabled={isPending || mediaRequestPending || reviewNeedsSavedClip}
          aria-describedby={mediaRequestPending ? `edit-staged-media-${position}` : reviewNeedsSavedClip ? `edit-review-availability-${position}` : undefined}
          className={editing ? "whitespace-normal px-3 leading-tight" : undefined}
          data-testid={position === "top" || !editing ? "track-publish-submit" : undefined}
          onClick={() => updateDiagnostics("button onClick", (current) => ({ buttonClicks: current.buttonClicks + 1 }))}>
          {isPending && submitMode === "publish" ? "Submitting…" : editing ? "Submit for review" : "Publish for Review"}
        </Button>
      </div>
      {mediaRequestPending && (
        <div className="flex basis-full flex-wrap items-center gap-x-3 border-t border-border pt-2 text-sm text-muted-foreground">
          <p id={`edit-staged-media-${position}`}>Confirm the current media request before saving track details or submitting for review.</p>
          <a href="#staged-media" className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">Open staged media</a>
        </div>
      )}
      {reviewNeedsSavedClip && !mediaRequestPending && (
        <div className="flex basis-full flex-wrap items-center gap-x-3 border-t border-border pt-2 text-sm text-muted-foreground">
          <p id={`edit-review-availability-${position}`}>Edit Track needs a saved Buyer clip before you can submit for review here.</p>
          {audioWorkspaceHref ? (
            <Link href={audioWorkspaceHref} onNavigate={confirmLeave} className="inline-flex min-h-11 items-center font-medium text-foreground underline underline-offset-4">
              Open audio workspace
            </Link>
          ) : (
            <Button type="button" variant="outline" size="lg" onClick={() => router.refresh()}>Check media status</Button>
          )}
        </div>
      )}
    </div>
  );

  function selectAsset(asset: keyof typeof assetRules, file?: File) {
    const error = editing ? validateAssetFile(file, assetRules[asset], false) : null;
    setAssetNames(current => ({ ...current, [asset]: file?.name }));
    setAssetErrors(current => ({ ...current, [asset]: error ?? "" }));
    if (asset === "coverArt") setArtworkFile(file && !error ? file : null);
  }

  const metadata = (
    <EditorSection section={editorSections[0]} editing={editing} legacyTitle="Track metadata"
      description="Describe the recording and the details buyers use to find it.">
      <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="sm:col-span-2 xl:col-span-4">
          <Field id="title" label={requiredLabel("Track Title")} helperText={minimumCharactersText(trackSubmissionFieldRules.title.minLength)} error={getErrorMessage(errors.title)}>
            {controlProps => <Input {...controlProps} {...register("title")} data-testid="track-title-input" />}
          </Field>
        </div>
        <div className="sm:col-span-2 xl:col-span-4">
          <Field id="description" label={requiredLabel("Description")} helperText={editing ? `Describe the sound, mood, or best use in at least ${trackSubmissionFieldRules.description.minLength} characters.` : minimumCharactersText(trackSubmissionFieldRules.description.minLength)} error={getErrorMessage(errors.description)}>
            {controlProps => <Textarea {...controlProps} {...register("description")} rows={3} />}
          </Field>
        </div>
        <Field id="genre" label={requiredLabel("Genre")} error={getErrorMessage(errors.genre)}>
          {controlProps => <Input {...controlProps} {...register("genre")} />}
        </Field>
        <Field id="subgenre" label={requiredLabel("Subgenre")} error={getErrorMessage(errors.subgenre)}>
          {controlProps => <Input {...controlProps} {...register("subgenre")} data-testid="track-subgenre-input" />}
        </Field>
        <div className="sm:col-span-2">
          <Field id="moods" label={requiredLabel("Moods")} helperText="Separate moods with commas." error={getErrorMessage(errors.moods)}>
            {controlProps => <Input {...controlProps} {...register("moods")} placeholder="Driving, bright, confident" data-testid="track-moods-input" />}
          </Field>
        </div>
        <Field id="bpm" label={requiredLabel("Tempo (BPM)")} helperText={numericRangeText(trackSubmissionFieldRules.bpm.min, trackSubmissionFieldRules.bpm.max, "beats per minute")} error={getErrorMessage(errors.bpm)}>
          {controlProps => <Input {...controlProps} type="number" {...register("bpm", { valueAsNumber: true })} />}
        </Field>
        <Field id="key" label={requiredLabel("Musical key")} error={getErrorMessage(errors.key)}>
          {controlProps => <Input {...controlProps} {...register("key")} />}
        </Field>
        <Field id="duration" label={requiredLabel("Duration (seconds)")} helperText={numericRangeText(trackSubmissionFieldRules.duration.min, trackSubmissionFieldRules.duration.max, "seconds")} error={getErrorMessage(errors.duration)}>
          {controlProps => <Input {...controlProps} type="number" {...register("duration", { valueAsNumber: true })} />}
        </Field>
        <Field id="releaseYear" label={requiredLabel("Release year")} helperText={numericRangeText(trackSubmissionFieldRules.releaseYear.min, trackSubmissionFieldRules.releaseYear.max)} error={getErrorMessage(errors.releaseYear)}>
          {controlProps => <Input {...controlProps} type="number" {...register("releaseYear", { valueAsNumber: true })} />}
        </Field>
        <fieldset className="grid min-w-0 gap-2 sm:col-span-2 sm:grid-cols-3 xl:col-span-4">
          <legend className="mb-2 text-sm font-medium">Recording characteristics</legend>
          {(["instrumental", "vocals", "explicit"] as const).map(name => (
            <ToggleField key={name} label={{ instrumental: "Instrumental", vocals: "Contains vocals", explicit: "Explicit content" }[name]}
              aria-invalid={Boolean(errors[name])} aria-describedby="track-characteristics-help track-characteristics-error" {...register(name)} />
          ))}
          <p id="track-characteristics-help" className="text-xs text-muted-foreground sm:col-span-3">Choose instrumental or vocals if one applies.</p>
          <FieldError id="track-characteristics-error" message={getErrorMessage(errors.instrumental) || getErrorMessage(errors.vocals) || getErrorMessage(errors.explicit)} />
        </fieldset>
        <div className="sm:col-span-2 xl:col-span-4">
          <Field id="lyrics" label={optionalLabel("Lyrics")} error={getErrorMessage(errors.lyrics)}>
            {controlProps => <Textarea {...controlProps} {...register("lyrics")} rows={3} />}
          </Field>
        </div>
      </div>
    </EditorSection>
  );

  const masterPicker = (
    <AssetPicker id="audioFile" testId="track-audio-input" inputRef={audioInputRef} rule={assetRules.audioFile}
      label={editing ? "Private master recording" : audioFileRequired ? requiredLabel("Full Audio") : optionalLabel("Full Audio")}
      description={editing ? "This upload does not generate a Buyer preview." : "The full-quality source stays private. Buyers hear the separate preview."}
      stored={Boolean(track?.audio_file_path || track?.audio_file_url)} selected={assetNames.audioFile} error={assetErrors.audioFile}
      requirement={editing && !track?.audio_file_path && !track?.audio_file_url ? "Required to save" : undefined}
      action={editing ? (track?.audio_file_path ? "Replace master" : "Choose master") : undefined}
      onSelect={file => selectAsset("audioFile", file)} />
  );
  const previewPicker = (
    <AssetPicker id="previewFile" testId="track-preview-input" inputRef={previewInputRef} rule={assetRules.previewFile}
      label={editing ? "Buyer preview audio" : previewFileRequired ? requiredLabel("Preview Audio") : optionalLabel("Preview Audio")}
      description="A separate clip for Buyer discovery and Buyer Preview."
      stored={Boolean(track?.preview_file_path)} selected={assetNames.previewFile} error={assetErrors.previewFile}
      requirement={editing && previewFileRequired ? "Required for review" : undefined}
      action={editing ? "Choose preview file" : undefined}
      onSelect={file => selectAsset("previewFile", file)} />
  );
  const artworkPicker = (
    <AssetPicker id="coverArtFile" testId="track-cover-art-input" inputRef={coverArtInputRef} rule={assetRules.coverArt}
      label={editing ? "Artwork file" : coverArtRequired ? requiredLabel("Cover art") : optionalLabel("Cover art")}
      description={editing ? "Choose a clear image for Buyer Preview. Save the track to apply your replacement." : "The image shown with the track to buyers."}
      stored={Boolean(track?.cover_art_path || track?.cover_art_url)} selected={assetNames.coverArt} error={assetErrors.coverArt}
      requirement={editing && !track?.cover_art_path && !track?.cover_art_url ? "Required to save" : undefined}
      action={editing ? (track?.cover_art_url ? "Replace artwork" : "Choose artwork") : undefined}
      onSelect={file => selectAsset("coverArt", file)} />
  );
  const waveformPicker = (
    <AssetPicker id="waveformFile" inputRef={waveformInputRef} rule={assetRules.waveformFile} label={optionalLabel("Waveform Preview")}
      description="An existing waveform file used by the preview player."
      stored={Boolean(track?.waveform_path || track?.waveform_preview_url)} selected={assetNames.waveformFile} error={assetErrors.waveformFile}
      action={editing ? "Choose waveform file" : undefined}
      onSelect={file => selectAsset("waveformFile", file)} />
  );
  const assets = (
    <EditorSection section={editorSections[1]} editing={editing} legacyTitle="Audio and artwork"
      description="Check your private recording, the clip buyers can hear, and the artwork that appears with the track.">
      {editing && track && editMedia ? (
        <EditTrackAudio media={editMedia} legacyMaster={Boolean(track.audio_file_path)} savedBuyerClip={Boolean(track.preview_file_path)}
          buyerPreviewHref={`/artist/tracks/${track.slug}/preview`} workspace={audioWorkspaceHref} onNavigate={confirmLeave}
          hasUnsavedDetails={hasUnsavedChanges} savingDetails={isPending} onMediaRequestPending={setMediaRequestPending}
          artwork={<>
            <ArtworkPreview saved={track.cover_art_url} file={artworkFile} />
            {editMedia.kind === "legacy" && artworkPicker}
          </>}
          legacyMasterPicker={editMedia.kind === "legacy" ? masterPicker : undefined}
          legacyOptions={editMedia.kind === "legacy" ? <>{previewPicker}{waveformPicker}</> : undefined} />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">{masterPicker}{previewPicker}{artworkPicker}{waveformPicker}</div>
      )}
    </EditorSection>
  );

  const rights = (
    <EditorSection section={editorSections[2]} editing={editing} legacyTitle="Rights holders and splits"
      description="List each contributor or rights holder and the share you are declaring."
      help="Publishing rights cover the underlying song. Master rights cover this recording. The entries here do not replace separate verification of either right.">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
        <div className="flex flex-wrap items-center gap-1">
          <span className="font-medium">Declared ownership total</span>
          {editing && <ArtistInfo label="About declared splits" compact>A split is the percentage attributed to a rights holder in this editor. The entries must total 100% before saving.</ArtistInfo>}
        </div>
        <DomainStatus tone={splitTotal === 100 ? "neutral" : "warning"}>{splitTotal}% of 100%</DomainStatus>
      </div>
      {fields.map((field, index) => {
        const holderErrors = rightsHolderErrors[index];
        return (
          <fieldset key={field.id} className="grid min-w-0 gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-4">
            <legend className="px-1 text-sm font-semibold">Rights holder {index + 1}</legend>
            <Field id={`rightsHolders.${index}.name`} label={requiredLabel("Name")} error={getErrorMessage(holderErrors?.name)}>
              {controlProps => <Input {...controlProps} {...register(`rightsHolders.${index}.name`)} />}
            </Field>
            <Field id={`rightsHolders.${index}.email`} label={requiredLabel("Email")} error={getErrorMessage(holderErrors?.email)}>
              {controlProps => <Input {...controlProps} type="email" {...register(`rightsHolders.${index}.email`)} />}
            </Field>
            <Field id={`rightsHolders.${index}.roleType`} label={requiredLabel("Role")} error={getErrorMessage(holderErrors?.roleType)}>
              {controlProps => (
                <Controller control={control} name={`rightsHolders.${index}.roleType`} render={({ field: roleField }) => (
                  <Select value={roleField.value} onValueChange={roleField.onChange}>
                    <SelectTrigger {...controlProps} ref={roleField.ref} onBlur={roleField.onBlur} className="w-full min-w-0">
                      <SelectValue placeholder="Choose role" />
                    </SelectTrigger>
                    <SelectContent>
                      {rightsHolderRoleValues.map(roleValue => <SelectItem key={roleValue} value={roleValue}>{rightsHolderRoleLabels[roleValue]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )} />
              )}
            </Field>
            <Field id={`rightsHolders.${index}.ownershipPercent`} label={requiredLabel("Ownership (%)")}
              error={getErrorMessage(holderErrors?.ownershipPercent)}>
              {controlProps => <Input {...controlProps} type="number" {...register(`rightsHolders.${index}.ownershipPercent`, { valueAsNumber: true })} />}
            </Field>
            {fields.length > 1 && (
              <div className="sm:col-span-2 xl:col-span-4">
                <Button type="button" variant="ghost" size="lg" className="px-2 text-muted-foreground" onClick={() => remove(index)}
                  aria-label={`Remove rights holder ${index + 1}`}>Remove holder</Button>
              </div>
            )}
          </fieldset>
        );
      })}
      {rightsHolderRootError && <p tabIndex={-1} data-editor-invalid className="text-sm text-destructive">{rightsHolderRootError}</p>}
      <Button type="button" variant="outline" size="lg" className="px-3"
        onClick={() => append({ name: "", email: "", roleType: "writer", ownershipPercent: 0 })}>
        <Plus aria-hidden="true" className="size-4" />Add rights holder
      </Button>
    </EditorSection>
  );

  const pricing = (
    <EditorSection section={editorSections[3]} editing={editing} legacyTitle="Licensing and pricing"
      description="Enter the price for each license type in US dollars."
      help="Digital campaign and broadcast cover different uses. Exclusive is the price for the exclusive option. Saving these amounts does not make a track available for checkout.">
      <div className="grid gap-4 lg:grid-cols-3">
        <Field id="priceDigital" label={requiredLabel("Digital campaign (USD)")} helperText={minimumValueText(trackSubmissionFieldRules.priceDigital.min)} error={getErrorMessage(errors.priceDigital)}>
          {controlProps => <Input {...controlProps} type="number" {...register("priceDigital", { valueAsNumber: true })} />}
        </Field>
        <Field id="priceBroadcast" label={requiredLabel("Broadcast (USD)")} helperText={minimumValueText(trackSubmissionFieldRules.priceBroadcast.min)} error={getErrorMessage(errors.priceBroadcast)}>
          {controlProps => <Input {...controlProps} type="number" {...register("priceBroadcast", { valueAsNumber: true })} />}
        </Field>
        <Field id="priceExclusive" label={requiredLabel("Exclusive (USD)")} helperText={minimumValueText(trackSubmissionFieldRules.priceExclusive.min)} error={getErrorMessage(errors.priceExclusive)}>
          {controlProps => <Input {...controlProps} type="number" {...register("priceExclusive", { valueAsNumber: true })} />}
        </Field>
      </div>
    </EditorSection>
  );

  return (
    <form ref={formRef} onChangeCapture={() => analytics.start()} onSubmit={handleFormSubmit} className="space-y-5" data-testid="track-submit-form">
      <input type="hidden" {...register("saveMode")} value={submitMode} readOnly />
      {editing && track && (
        <>
          <div className="space-y-1 [overflow-wrap:anywhere]">
            <Link href={`/artist/tracks/${track.slug}`} onNavigate={confirmLeave}
              className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">
              <ArrowLeft aria-hidden="true" className="size-4" />Back to track details
            </Link>
            <ArtistPageHeading title="Edit Track" description={`${track.title} · ${track.artist_name}`} />
          </div>
          <nav aria-label="Edit Track sections" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {editorSections.map(({ id, label, icon: Icon }) => (
              <a key={id} href={`#${id}`} className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium leading-tight hover:bg-muted">
                <Icon aria-hidden="true" className="size-4 shrink-0 text-accent" />{label}
              </a>
            ))}
          </nav>
          {editorActions("top")}
        </>
      )}
      {state.message && <Banner ref={feedbackRef} success={state.success} message={state.message} />}
      {metadata}
      {assets}
      {editing ? <>{rights}{pricing}</> : <>{pricing}{rights}</>}
      {editorActions("bottom")}
      {submitDebugEnabled ? <SubmitDiagnosticPanel diagnostics={diagnostics} /> : null}
    </form>
  );
}

function buildInitialValues(track: Track): TrackSubmissionValues {
  const digital = track.license_options.find((option) => option.slug === "digital-campaign");
  const broadcast = track.license_options.find((option) => option.slug === "broadcast");
  const exclusive = track.license_options.find((option) => option.slug === "exclusive-buyout");

  return {
    title: track.title,
    description: track.description,
    genre: track.genre,
    subgenre: track.subgenre,
    moods: track.mood.join(", "),
    bpm: track.bpm,
    key: track.key,
    duration: track.duration_seconds,
    instrumental: track.instrumental,
    vocals: track.vocals,
    explicit: track.explicit,
    lyrics: track.lyrics || "",
    releaseYear: track.release_year,
    priceDigital: digital?.price_override || digital?.base_price || 1200,
    priceBroadcast: broadcast?.price_override || broadcast?.base_price || 4800,
    priceExclusive: exclusive?.price_override || exclusive?.base_price || 18000,
    saveMode: "draft",
    rightsHolders: track.rights_holders.map((holder) => ({
      name: holder.name,
      email: holder.email,
      roleType: holder.role_type as TrackSubmissionValues["rightsHolders"][number]["roleType"],
      ownershipPercent: holder.ownership_percent
    }))
  };
}

function EditorSection({ section, editing, legacyTitle, description, help, action, children }: {
  section: (typeof editorSections)[number];
  editing: boolean;
  legacyTitle: string;
  description: string;
  help?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { id, label, icon: Icon } = section;
  return (
    <section id={id} aria-labelledby={id + "-heading"} tabIndex={-1}
      className="scroll-mt-5 rounded-xl border border-border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-5">
        <div className="flex min-w-0 items-start gap-3">
          {editing && <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent/10 text-accent"><Icon aria-hidden="true" className="size-4" /></span>}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-1">
              <h2 id={id + "-heading"} className="text-lg font-semibold tracking-tight">{editing ? label : legacyTitle}</h2>
              {editing && help && <ArtistInfo label={`About ${label.toLowerCase()}`} compact>{help}</ArtistInfo>}
            </div>
            <p className="mt-1 text-sm leading-5 text-muted-foreground">{description}</p>
          </div>
        </div>
        {action}
      </header>
      <div className="space-y-4 px-4 py-4 sm:px-5 sm:py-5">{children}</div>
    </section>
  );
}

type FieldControlProps = { id: string; "aria-invalid": boolean; "aria-describedby"?: string };

function Field({ id, label, error, helperText, help, children }: {
  id: string;
  label: string;
  error?: string;
  helperText?: string;
  help?: string;
  children: (props: FieldControlProps) => ReactNode;
}) {
  const description = [helperText && id + "-help", error && id + "-error"].filter(Boolean).join(" ");
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-x-1">
        <Label htmlFor={id}>{label}</Label>
        {help && <ArtistInfo label={`About ${label.toLowerCase()}`} compact>{help}</ArtistInfo>}
      </div>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": description || undefined })}
      {helperText && <p id={id + "-help"} className="text-xs leading-5 text-muted-foreground">{helperText}</p>}
      <FieldError id={id + "-error"} message={error} />
    </div>
  );
}

function AssetPicker({ id, testId, label, description, rule, requirement, stored, selected, error, inputRef, action, onSelect }: {
  id: string;
  testId?: string;
  label: string;
  description: string;
  rule: (typeof assetRules)[keyof typeof assetRules];
  requirement?: string;
  stored: boolean;
  selected?: string;
  error?: string;
  inputRef: RefObject<HTMLInputElement | null>;
  action?: string;
  onSelect: (file?: File) => void;
}) {
  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-border bg-muted/20 p-3">
      <Field id={id} label={label} helperText={`${description} ${assetRuleText(rule)}.`} error={error}>
        {controlProps => {
          const picker = <Input {...controlProps} data-testid={testId} ref={inputRef} type="file"
            accept={rule.allowedExtensions.join(",")}
            className={action ? "sr-only" : "min-h-11 min-w-0 cursor-pointer text-sm"}
            aria-describedby={[controlProps["aria-describedby"], id + "-state"].filter(Boolean).join(" ")}
            onChange={event => onSelect(event.target.files?.[0])} />;
          return action ? (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor={id} className="relative inline-flex min-h-11 cursor-pointer items-center rounded-md border border-border bg-background px-3 text-sm font-medium focus-within:ring-2 focus-within:ring-ring">
                {picker}<span aria-hidden="true">{action}</span>
              </label>
              {selected && <Button type="button" variant="ghost" size="lg" className="px-3" onClick={() => {
                if (inputRef.current) { inputRef.current.value = ""; inputRef.current.focus(); }
                onSelect();
              }}>Clear selection</Button>}
            </div>
          ) : picker;
        }}
      </Field>
      <div id={id + "-state"} className="flex flex-wrap items-center gap-2">
        <DomainStatus tone={requirement ? "warning" : "neutral"}>{stored ? "File saved" : requirement || "No file saved"}</DomainStatus>
        {selected && <p className="min-w-0 break-all text-xs font-medium">{error ? "Selection needs attention" : "Selected for next save"}: {selected}</p>}
      </div>
    </div>
  );
}

function ArtworkPreview({ saved, file }: { saved?: string | null; file: File | null }) {
  const [selected, setSelected] = useState<{ file: File; url: string } | null>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const frame = requestAnimationFrame(() => setSelected({ file, url }));
    return () => {
      cancelAnimationFrame(frame);
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const candidate = selected?.file === file ? selected?.url : undefined;
  return (
    <div className={candidate ? "grid grid-cols-2 gap-3" : ""}>
      <ArtworkImage src={saved} label="Current track artwork" />
      {candidate && <ArtworkImage src={candidate} label="Selected artwork · not saved" />}
    </div>
  );
}

function ArtworkImage({ src, label }: { src?: string | null; label: string }) {
  const [failed, setFailed] = useState<string>();
  const supported = src && /^(https?:\/\/|blob:|\/(?!\/))/i.test(src);
  return (
    <figure className="min-w-0 space-y-1.5">
      <div className="relative grid aspect-square max-h-60 place-items-center overflow-hidden rounded-lg border border-border bg-muted/30 p-3 text-center text-xs text-muted-foreground">
        {supported && src !== failed ? (
          <Image src={src} alt={label} fill unoptimized className="object-contain" onError={() => setFailed(src)} />
        ) : src ? "Image preview unavailable" : "No saved artwork"}
      </div>
      <figcaption className="text-xs font-medium">{label}</figcaption>
    </figure>
  );
}

const ToggleField = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { label: string }>(function ToggleField(
  props,
  ref
) {
  const { label, ...inputProps } = props;
  return (
    <label className="flex items-center justify-between rounded-lg border border-border bg-background px-4 py-3 text-sm">
      <span>{label}</span>
      <input ref={ref} type="checkbox" className="h-4 w-4 rounded border-border" {...inputProps} />
    </label>
  );
});

function FieldError({ id, message }: { id?: string; message?: string }) {
  if (!message) return null;
  return <p id={id} className="text-sm text-destructive sm:col-span-full">{message}</p>;
}

function getErrorMessage(
  error?: unknown
): string | undefined {
  if (!error) {
    return undefined;
  }

  if (typeof error === "string") {
    return error;
  }

  if (typeof error === "object" && "message" in error && typeof error.message === "string") {
    return error.message;
  }

  return undefined;
}

function findFirstFormErrorMessage(errors: FieldErrors<TrackSubmissionValues>): string | undefined {
  for (const error of Object.values(errors)) {
    const directMessage = getErrorMessage(error as FieldError | Merge<FieldError, FieldErrorsImpl<Record<string, never>>>);
    if (directMessage) {
      return directMessage;
    }

    if (Array.isArray(error)) {
      for (const nestedError of error) {
        const nestedMessage = findFirstFormErrorMessage(nestedError as FieldErrors<TrackSubmissionValues>);
        if (nestedMessage) {
          return nestedMessage;
        }
      }
    } else if (error && typeof error === "object") {
      const nestedMessage = findFirstFormErrorMessage(error as FieldErrors<TrackSubmissionValues>);
      if (nestedMessage) {
        return nestedMessage;
      }
    }
  }

  return undefined;
}

function focusFirstAssetError(
  assetErrors: Record<string, string>,
  refs: Record<string, RefObject<HTMLInputElement | null>>
) {
  const firstAssetKey = Object.keys(assetErrors).find((key) => assetErrors[key]);
  if (!firstAssetKey) {
    return;
  }

  const input = refs[firstAssetKey]?.current;
  input?.scrollIntoView({ block: "center", behavior: "smooth" });
  input?.focus();
}

function serializeFormErrors(errors: FieldErrors<TrackSubmissionValues>): string {
  const flattened: Record<string, string> = {};

  const visit = (value: unknown, path: string[]) => {
    if (!value || typeof value !== "object") {
      return;
    }

    const message = getErrorMessage(value as FieldError | Merge<FieldError, FieldErrorsImpl<Record<string, never>>>);
    if (message) {
      flattened[path.join(".") || "form"] = message;
      return;
    }

    Object.entries(value as Record<string, unknown>).forEach(([key, nestedValue]) => {
      if (key === "ref") {
        return;
      }

      visit(nestedValue, [...path, key]);
    });
  };

  visit(errors, []);
  return JSON.stringify(flattened);
}

function serializeAssetValidationDetails(
  assets: Record<
    string,
    {
      file: File | null | undefined;
      rule: (typeof assetRules)[keyof typeof assetRules];
      required: boolean;
      validationError?: string;
    }
  >
): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(assets).map(([key, asset]) => [
        key,
        {
          fileName: asset.file?.name || "",
          fileSize: asset.file?.size ?? 0,
          fileType: asset.file?.type || "",
          required: asset.required,
          maxSizeBytes: asset.rule.maxSizeBytes,
          allowedExtensions: asset.rule.allowedExtensions,
          validationError: asset.validationError || ""
        }
      ])
    )
  );
}

function inspectPublishButtonState(): SubmitDiagnostics["buttonState"] {
  if (typeof document === "undefined") {
    return initialSubmitDiagnostics.buttonState;
  }

  const button = document.querySelector<HTMLButtonElement>('[data-testid="track-publish-submit"]');
  const form = document.querySelector<HTMLFormElement>('[data-testid="track-submit-form"]');

  if (!button) {
    return {
      ...initialSubmitDiagnostics.buttonState,
      coveredBy: "button-not-found",
      nestedForms: form?.querySelectorAll("form").length ?? 0
    };
  }

  const style = window.getComputedStyle(button);
  const rect = button.getBoundingClientRect();
  const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) as HTMLElement | null;
  const targetLabel = target
    ? `${target.tagName.toLowerCase()}${target.dataset.testid ? `[data-testid="${target.dataset.testid}"]` : ""}`
    : "none";

  return {
    insideForm: Boolean(form && form.contains(button)),
    disabled: button.disabled,
    type: button.type,
    value: button.value,
    pointerEvents: style.pointerEvents,
    coveredBy: targetLabel,
    nestedForms: form?.querySelectorAll("form").length ?? 0
  };
}

function SubmitDiagnosticPanel({ diagnostics }: { diagnostics: SubmitDiagnostics }) {
  const rows = [
    ["marker", "SYNC_SUBMIT_DIAGNOSTIC_V1"],
    ["mounted", diagnostics.mounted ? "true" : "false"],
    ["buttonClicks", String(diagnostics.buttonClicks)],
    ["nativeSubmits", String(diagnostics.nativeSubmits)],
    ["validSubmits", String(diagnostics.validSubmits)],
    ["invalidSubmits", String(diagnostics.invalidSubmits)],
    ["assetValidations", String(diagnostics.assetValidations)],
    ["assetValidationDetails", diagnostics.assetValidationDetails],
    ["nextAssetErrors", diagnostics.nextAssetErrors],
    ["nextAssetErrorKeys", diagnostics.nextAssetErrorKeys],
    ["firstAssetError", diagnostics.firstAssetError],
    ["assetErrorBranchEntered", String(diagnostics.assetErrorBranchEntered)],
    ["afterAssetErrorBranch", String(diagnostics.afterAssetErrorBranch)],
    ["uploadStarted", String(diagnostics.uploadStarted)],
    ["coverArt", String(diagnostics.coverArt)],
    ["audioFile", String(diagnostics.audioFile)],
    ["previewFile", String(diagnostics.previewFile)],
    ["waveformFile", String(diagnostics.waveformFile)],
    ["lastStep", diagnostics.lastStep],
    ["insideForm", String(diagnostics.buttonState.insideForm)],
    ["buttonDisabled", String(diagnostics.buttonState.disabled)],
    ["buttonType", diagnostics.buttonState.type],
    ["buttonValue", diagnostics.buttonState.value],
    ["pointerEvents", diagnostics.buttonState.pointerEvents],
    ["coveredBy", diagnostics.buttonState.coveredBy],
    ["nestedForms", String(diagnostics.buttonState.nestedForms)],
    ["formState.errors", diagnostics.formErrors]
  ];

  return (
    <aside
      data-testid="submit-debug-panel"
      className="fixed inset-x-3 bottom-3 z-50 max-h-[45vh] overflow-auto rounded-lg border border-amber-500/40 bg-background/95 p-3 text-xs shadow-xl backdrop-blur"
    >
      <div className="mb-2 font-semibold text-amber-700 dark:text-amber-300">Temporary Artist Submit Diagnostics</div>
      <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-all font-mono text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}

const Banner = forwardRef<HTMLDivElement, { success: boolean; message: string }>(function Banner({ success, message }, ref) {
  return (
    <div ref={ref} tabIndex={-1} role={success ? "status" : "alert"}
      className={
        success
          ? "rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-4 text-sm text-emerald-700 dark:text-emerald-300"
          : "rounded-lg border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive"
      }
    >
      {message}
    </div>
  );
});

function requiredLabel(label: string) {
  return `${label} *`;
}

function optionalLabel(label: string) {
  return `${label} (Optional)`;
}

function minimumCharactersText(minLength: number) {
  return `Minimum ${minLength} ${minLength === 1 ? "character" : "characters"}`;
}

function minimumValueText(minValue: number) {
  return `Minimum ${formatWholeDollarAmount(minValue)}`;
}

function numericRangeText(min: number, max: number, unit?: string) {
  const suffix = unit ? ` ${unit}` : "";
  return `${min}–${max}${suffix}`;
}

function assetRuleText(rule: (typeof assetRules)[keyof typeof assetRules]) {
  return `${formatAllowedExtensions(rule.allowedExtensions)} • ${Math.round(rule.maxSizeBytes / (1024 * 1024))} MB max`;
}

function formatAllowedExtensions(extensions: readonly string[]) {
  const labels = extensions.map(formatExtensionLabel);
  if (labels.length <= 1) {
    return labels[0] || "";
  }

  return `${labels.slice(0, -1).join(", ")}, or ${labels[labels.length - 1]}`;
}

function formatExtensionLabel(extension: string) {
  const label = extension.replace(".", "").toLowerCase();
  if (label === "webp") {
    return "WebP";
  }

  return label.toUpperCase();
}

function formatWholeDollarAmount(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
  }).format(value);
}
