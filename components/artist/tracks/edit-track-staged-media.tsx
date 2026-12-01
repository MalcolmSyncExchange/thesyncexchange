"use client";

import { AudioLines, FileImage, RotateCcw } from "lucide-react";
import { useCallback, useState } from "react";

import { ArtistInfo } from "@/components/artist/artist-info";
import { RecordingPlayer } from "@/components/audio/recording-player";
import { Button } from "@/components/ui/button";
import { DomainStatus } from "@/components/ui/domain-status";
import { MEDIA_PROFILES } from "@/contracts/submission-media/profiles";
import { recordingSelection } from "@/lib/media/preview-selection.mjs";
import { mediaMessage, validateUploadFile } from "@/lib/media/upload-contract";
import { humanBytes } from "@/lib/media/upload-progress.mjs";
import type { Candidate, CandidateJob, CandidateKind } from "./edit-track-candidate-client";
import { useEditTrackCandidates } from "./use-edit-track-candidates";

type Region = { asset: string; start: number; end: number };

const candidateStates = {
  reserved: "Upload incomplete",
  uploaded: "Uploaded · awaiting validation",
  verifying: "Validating file",
  ready: "Validated",
  failed: "Needs attention",
  expired: "Upload expired",
} as const;

function time(ms: number) {
  return `${Math.floor(ms / 60_000)}:${((ms % 60_000) / 1_000).toFixed(3).padStart(6, "0")}`;
}

function StagedUpload({ label, kind, disabled, onFile }: {
  label: string;
  kind: CandidateKind;
  disabled: boolean;
  onFile: (file: File) => void;
}) {
  return (
    <label className={`relative inline-flex min-h-11 items-center rounded-md border px-3 text-sm font-medium focus-within:ring-2 focus-within:ring-ring ${disabled ? "opacity-50" : "cursor-pointer hover:bg-muted"}`}>
      <input type="file" className="sr-only" aria-label={label} disabled={disabled}
        accept={kind === "source_master" ? ".wav,.aif,.aiff,.aifc,.flac" : ".jpg,.jpeg,.png,.webp"}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) onFile(file);
          event.currentTarget.value = "";
        }} />
      <span aria-hidden="true">{label}</span>
    </label>
  );
}

function StagedFile({ candidate, label, allowTransfer, allowDiscard, onResume, onDiscard }: {
  candidate: Candidate;
  label: string;
  allowTransfer: boolean;
  allowDiscard: boolean;
  onResume: (file: File) => void;
  onDiscard: () => void;
}) {
  const { asset, stale } = candidate;
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-0.5 break-words text-sm font-semibold">{asset.filename || label}</p>
        </div>
        <DomainStatus tone={stale || asset.state === "failed" || asset.state === "expired" ? "warning" : "neutral"}>
          {stale ? "Staged file is out of date" : candidateStates[asset.state] || "Status unavailable"}
        </DomainStatus>
      </div>
      {asset.error_code && <p className="mt-2 text-sm text-muted-foreground">{mediaMessage(asset.error_code)}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {!stale && asset.state === "reserved" && (asset.kind === "artwork" || asset.kind === "source_master") && (
          <StagedUpload kind={asset.kind} label={asset.kind === "artwork" ? "Resume artwork upload" : "Resume master upload"}
            disabled={!allowTransfer} onFile={onResume} />
        )}
        <Button type="button" variant="ghost" size="lg" className="px-3" disabled={!allowDiscard} onClick={onDiscard}>
          {asset.kind === "artwork" ? "Discard staged artwork" : "Discard staged master"}
        </Button>
      </div>
      {stale && <p className="mt-2 text-xs text-muted-foreground">Saved track or media changed after staging. Discard this file to start again.</p>}
    </div>
  );
}

function isActive(job: CandidateJob) {
  return ["queued", "retry_wait", "running"].includes(job.state);
}

export function EditTrackStagedMedia({ submission, eligible, hasUnsavedDetails, onStagedChange }: {
  submission: string;
  eligible: boolean;
  hasUnsavedDetails: boolean;
  onStagedChange: (value: boolean) => void;
}) {
  const lifecycle = useEditTrackCandidates(submission, onStagedChange);
  const [selection, setSelection] = useState<Region | null>(null);
  const [selectionError, setSelectionError] = useState("");
  const selectRegion = useCallback((asset: string, start: number, end: number) => {
    setSelection(value => value?.asset === asset && value.start === start && value.end === end ? value : { asset, start, end });
  }, []);
  const master = lifecycle.state?.candidates.find(item => item.asset.kind === "source_master");
  const artwork = lifecycle.state?.candidates.find(item => item.asset.kind === "artwork");
  const canAct = !!lifecycle.state && !lifecycle.readError && !!lifecycle.capabilities?.drafts && !lifecycle.busy && !lifecycle.pending;
  const canUpload = canAct && eligible && !!lifecycle.capabilities?.uploads;
  const source = master?.asset;
  const waveform = master?.waveform;
  const duration = source?.duration_us ?? 0;
  const canPlay = source?.state === "ready" && waveform?.state === "ready" && waveform.source_id === source.id &&
    !master?.stale && Number.isSafeInteger(duration) &&
    duration >= MEDIA_PROFILES.source.minDurationUs && duration <= MEDIA_PROFILES.source.maxDurationUs;
  const previews = master?.previews.filter(clip => clip.kind === "buyer_preview" && clip.source_id === source?.id) ?? [];
  const recent = previews.at(-1);
  const initialSelection = canPlay
    ? recordingSelection(duration, recent?.start_ms ?? 0, { start_ms: recent?.start_ms ?? null, end_ms: recent?.end_ms ?? null })
    : null;
  const desired = selection && selection.asset === source?.id ? selection : initialSelection && { start: initialSelection.startMs, end: initialSelection.endMs };
  const selectedPreview = desired && previews.findLast(clip => clip.start_ms === desired.start && clip.end_ms === desired.end);
  const compatibleRegion = !!desired && (duration < 15_000_000 || desired.end % 100 === 0);
  const readyPreview = selectedPreview && selectedPreview.state === "ready" && (selectedPreview.duration_us ?? 0) > 0
    ? selectedPreview : undefined;
  const previewJob = selectedPreview && master?.jobs.findLast(job => job.asset_id === selectedPreview.id);
  const processing = Boolean(master?.jobs.some(isActive) || artwork?.jobs.some(isActive));
  const availableArtwork = !artwork || artwork.asset.state === "ready" && !artwork.stale;
  const canSave = !!(canAct && eligible && canPlay && readyPreview && availableArtwork && !processing);

  function choose(kind: CandidateKind, file: File, candidate?: Candidate) {
    setSelectionError("");
    try {
      validateUploadFile(file, kind === "artwork" ? "artwork" : "master");
      if (candidate) lifecycle.resume(candidate, file);
      else lifecycle.reserve(kind, file);
    } catch (error) {
      setSelectionError(error instanceof Error ? error.message : "Choose a supported file.");
    }
  }

  function retryJobs(candidate: Candidate) {
    const jobs = candidate.jobs.filter(job => job.state === "failed" && job.retryable && job.attempt < job.max_attempts &&
      (job.asset_id === candidate.asset.id || job.asset_id === candidate.waveform?.id || job.asset_id === selectedPreview?.id));
    return jobs.map(job => (
      <Button key={job.id} type="button" variant="outline" size="lg" disabled={!canAct || !eligible || candidate.stale}
        onClick={() => lifecycle.update(revision => ({ action: "retry", asset: candidate.asset.id, job: job.id,
          revision, key: crypto.randomUUID() }), "Processing retry queued.")}>
        <RotateCcw aria-hidden="true" className="size-4" />
        Retry {job.asset_id === selectedPreview?.id ? "preview" : job.asset_id === candidate.waveform?.id ? "waveform" : candidate.asset.kind === "artwork" ? "artwork" : "master"} processing
      </Button>
    ));
  }

  return (
    <section id="staged-media" tabIndex={-1} aria-labelledby="staged-media-title" className="scroll-mt-5 space-y-4 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <AudioLines aria-hidden="true" className="size-4 text-accent" />
        <h3 className="font-semibold" id="staged-media-title">Staged media</h3>
        <ArtistInfo label="About staged media" compact>Staged media is private and separate from saved media until you use Save media draft. Sending a track for review remains a separate action.</ArtistInfo>
      </div>
      <p className="text-sm leading-5 text-muted-foreground">
        Stage a replacement master to choose and generate its preview. Your saved media stays in place until you explicitly save the staged package.
      </p>
      {!lifecycle.state && !lifecycle.readError && <p role="status" className="text-sm text-muted-foreground">Checking staged media…</p>}
      {lifecycle.readError && <p role="alert" className="text-sm text-destructive">Staged media status is unavailable. Check again before making changes.</p>}
      {!eligible && <p className="text-sm text-muted-foreground">A ready saved master and an editable track are required. Staging is unavailable during an audio review.</p>}
      {lifecycle.state && !lifecycle.readError && !lifecycle.capabilities?.uploads &&
        <p className="text-sm text-muted-foreground">Private upload availability could not be confirmed. Check status before uploading.</p>}
      {processing && lifecycle.capabilities?.processing === false &&
        <p role="status" className="text-sm text-muted-foreground">Processing is temporarily unavailable. Your staged file can stay in place while you wait.</p>}
      {lifecycle.notice && <p role="status" className="text-sm text-muted-foreground">{lifecycle.notice}</p>}
      {(selectionError || lifecycle.error) && <p role="alert" className="text-sm text-destructive">{selectionError || lifecycle.error}</p>}
      {lifecycle.pending && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-3 text-sm">
          <span>Confirm the last request before making another change.</span>
          <Button type="button" variant="outline" onClick={lifecycle.retryPending} disabled={lifecycle.busy}>Retry last request</Button>
        </div>
      )}
      {lifecycle.progress && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p role="status" className="text-sm">{lifecycle.progress.stage === "uploading"
            ? `Uploading ${humanBytes(lifecycle.progress.bytes)} of ${humanBytes(lifecycle.progress.total)}`
            : lifecycle.progress.stage === "checking" ? "Checking selected file identity" : lifecycle.progress.stage}</p>
          {lifecycle.progress.stage === "uploading" && <progress aria-label="Private upload progress" className="w-full"
            max={lifecycle.progress.total} value={lifecycle.progress.bytes} />}
          {lifecycle.transferring && <Button type="button" variant="outline" onClick={lifecycle.pause}>Pause upload</Button>}
        </div>
      )}

      {master ? (
        <>
          <StagedFile candidate={master} label="Staged master · not saved" allowTransfer={canUpload}
            allowDiscard={canAct && !master.jobs.some(job => job.state === "running")}
            onResume={file => choose("source_master", file, master)} onDiscard={() => lifecycle.abandon(master)} />
          {canPlay && source && waveform && initialSelection && desired ? (
            <div className="space-y-3">
              <RecordingPlayer key={source.id} submission={submission} source={source} waveformUrl={`/api/media/${submission}/${waveform.id}`}
                selection={{ start_ms: selectedPreview?.start_ms ?? initialSelection.startMs, end_ms: selectedPreview?.end_ms ?? initialSelection.endMs }}
                preview={readyPreview} onRegionChange={selectRegion} disabled={!canAct || !eligible}
                previewLabels={{ region: "staged region", generated: "generated clip" }} manualSelection preauthorize={false} />
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
                <div>
                  <p className="text-sm font-semibold">Selected region · {time(desired.start)} to {time(desired.end)}</p>
                  <p className="text-xs text-muted-foreground">Duration {time(desired.end - desired.start)} · {readyPreview ? "matching clip ready"
                    : previewJob?.state === "failed" ? "clip generation failed" : selectedPreview ? "clip queued or processing" : "selection only · clip not generated"}</p>
                </div>
                {!selectedPreview && <Button type="button" variant="outline" size="lg" disabled={!canAct || !eligible || !compatibleRegion}
                  onClick={() => lifecycle.update(revision => ({ action: "preview", asset: source.id, start: desired.start, end: desired.end,
                    key: crypto.randomUUID(), revision }), "Preview queued for secure processing.")}>Generate preview</Button>}
              </div>
            </div>
          ) : !master.stale && source?.state !== "reserved" && (
            <p className="text-sm text-muted-foreground">
              {source?.state === "failed" || waveform?.state === "failed" ? "The staged waveform is unavailable. Retry processing if available or replace the file."
                : "The staged waveform appears after the private file passes validation and processing."}
            </p>
          )}
          <div className="flex flex-wrap gap-2">{retryJobs(master)}</div>
        </>
      ) : (
        <div className="space-y-2">
          <StagedUpload kind="source_master" label="Stage replacement master" disabled={!canUpload} onFile={file => choose("source_master", file)} />
          <p className="text-xs text-muted-foreground">WAV, AIFF / AIFF-C or FLAC · up to 150 MB</p>
        </div>
      )}
      {artwork ? (
        <>
          <StagedFile candidate={artwork} label="Staged cover artwork · not saved" allowTransfer={canUpload}
            allowDiscard={canAct && !artwork.jobs.some(job => job.state === "running")}
            onResume={file => choose("artwork", file, artwork)} onDiscard={() => lifecycle.abandon(artwork)} />
          <div className="flex flex-wrap gap-2">{retryJobs(artwork)}</div>
        </>
      ) : master && !master.stale && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <FileImage aria-hidden="true" className="size-4" />
          <StagedUpload kind="artwork" label="Stage artwork with this master" disabled={!canUpload} onFile={file => choose("artwork", file)} />
          <span>Optional · JPEG, PNG or WebP · up to 10 MB</span>
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3 border-t border-border pt-3">
        <div className="basis-64 text-xs leading-5 text-muted-foreground">
          {master && <p>This saves the exact ready media package as a draft. Review and publication remain separate.</p>}
          {master && hasUnsavedDetails && <p>Your unsaved track details stay here. Use the track’s Save draft button after saving or discarding the staged media.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="ghost" disabled={lifecycle.busy} onClick={lifecycle.checkStatus}>Check staged status</Button>
          {master && <Button type="button" size="lg" disabled={!canSave} onClick={() => {
            if (!canSave || !source || !waveform || !readyPreview) return;
            lifecycle.update(revision => ({ action: "commit", master: source.id, waveform: waveform.id, preview: readyPreview.id,
              artwork: artwork?.asset.id ?? null, mode: "draft", revision, key: crypto.randomUUID() }),
            "Media draft saved. Track details use the separate Save draft button.");
          }}>Save media draft</Button>}
        </div>
      </div>
    </section>
  );
}
