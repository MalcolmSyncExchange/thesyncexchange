import "server-only";

import { z } from "zod";
import type { ArtistMediaAsset } from "@/contracts/submission-media/profiles";
import { MEDIA_PROFILES } from "@/contracts/submission-media/profiles";
import { recordingProcessing } from "@/lib/media/audio-workflow.mjs";
import { recordingSelection } from "@/lib/media/preview-selection.mjs";
import { mediaMessage, type UploadState } from "@/lib/media/upload-contract";
import { activeMaster, currentMedia } from "@/lib/media/upload-progress.mjs";
import { readEditTrackMediaSnapshot } from "@/services/media/edit-track-snapshot";
import { readUploads } from "@/services/media/uploads";

export type SavedClipSource = {
  source: ArtistMediaAsset;
  waveformId: string;
  selection: { start_ms: number; end_ms: number };
};

type TrackPlayer = {
  source: ArtistMediaAsset;
  waveformUrl: string;
  selection: { start_ms: number; end_ms: number };
  preview?: ArtistMediaAsset;
};

export type EditTrackMedia =
  | { kind: "legacy" }
  | { kind: "unavailable"; submission?: string }
  | {
      kind: "managed";
      submission: string;
      savedMaster?: string;
      savedArtwork?: string;
      canStage: boolean;
      workingMaster?: string;
      status: string;
      problem?: string;
      review: "pending" | "approved" | "rejected" | null;
      waveformUrl?: string;
      savedClipSource?: SavedClipSource;
      player?: TrackPlayer;
    };

const uuid = z.string().uuid();

export async function getEditTrackMedia(trackId: string): Promise<EditTrackMedia> {
  let submission: string | undefined;
  try {
    const snapshot = await readEditTrackMediaSnapshot(trackId);
    if (snapshot.status === "unlinked") return { kind: "legacy" };
    if (snapshot.status !== "linked") return { kind: "unavailable" };
    submission = uuid.parse(snapshot.submission_id);
    const state = await readUploads(submission);
    if (state.track_id !== trackId || state.submission_id !== submission) return { kind: "unavailable" };

    const active = activeMaster(state)?.asset;
    const { source, waveform, previews } = currentMedia(state);
    const generated = previews.findLast(asset => asset.state === "ready" &&
      uuid.safeParse(asset.id).success && Number.isSafeInteger(asset.duration_us) && asset.duration_us! > 0);
    const progress = recordingProcessing(state);
    const detail: Extract<EditTrackMedia, { kind: "managed" }> = {
      kind: "managed",
      submission,
      savedArtwork: snapshot.saved.artwork?.filename,
      canStage: !snapshot.review_pending && state.review?.state !== "pending" &&
        (snapshot.track_status === "draft" || snapshot.track_status === "approved") &&
        source?.state === "ready" && snapshot.saved.master?.id === source.id,
      savedMaster: state.current_source?.state === "ready" && state.current_source.id !== active?.id
        ? state.current_source.filename || "Saved master recording" : undefined,
      workingMaster: active?.filename,
      status: !active ? "No working master" : active.state === "reserved" ? "Upload incomplete"
        : progress.state === "failed" || active.state === "failed" || active.state === "expired" ? "Needs attention"
        : progress.state === "paused" ? "Processing paused"
        : progress.state === "succeeded" ? "Waveform ready"
        : progress.state === "waiting" ? "Waveform unavailable" : progress.stage,
      problem: mediaMessage(active?.error_code ?? waveform?.error_code ?? progress.jobs.find(job => job.state === "failed")?.error_code) || undefined,
      review: state.review?.state === "pending" || state.review?.state === "approved" || state.review?.state === "rejected" ? state.review.state : null,
    };
    const duration = source?.duration_us;
    if (source?.kind !== "source_master" || source.state !== "ready" || !uuid.safeParse(source.id).success ||
      typeof duration !== "number" || !Number.isSafeInteger(duration) ||
      duration < MEDIA_PROFILES.source.minDurationUs || duration > MEDIA_PROFILES.source.maxDurationUs ||
      waveform?.kind !== "waveform" || waveform.state !== "ready" || waveform.source_id !== source.id || !uuid.safeParse(waveform.id).success) return detail;

    const waveformUrl = `/api/media/${submission}/${waveform.id}`;
    const { start_ms, end_ms } = state.selection;
    const region = recordingSelection(duration, start_ms ?? 0, state.selection);
    const playerSource = { id: source.id, kind: source.kind, state: source.state, duration_us: duration, accepted: source.accepted };
    const savedClipSource: SavedClipSource | undefined = source.id === snapshot.saved.master?.id && waveform.id === snapshot.saved.waveform?.id
      ? { source: playerSource, waveformId: waveform.id, selection: { start_ms: region.startMs, end_ms: region.endMs } } : undefined;
    if (start_ms !== region.startMs || end_ms !== region.endMs) return { ...detail, waveformUrl, savedClipSource };
    return { ...detail, waveformUrl, savedClipSource, player: {
      source: playerSource,
      waveformUrl,
      selection: { start_ms, end_ms },
      preview: generated && { id: generated.id, kind: generated.kind, state: generated.state, accepted: generated.accepted,
        duration_us: generated.duration_us, start_ms: generated.start_ms, end_ms: generated.end_ms, source_id: generated.source_id },
    } };
  } catch {
    return { kind: "unavailable", submission };
  }
}
