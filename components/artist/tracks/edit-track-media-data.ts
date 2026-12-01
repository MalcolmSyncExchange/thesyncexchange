import "server-only";

import { z } from "zod";
import type { ArtistMediaAsset } from "@/contracts/submission-media/profiles";
import { MEDIA_PROFILES } from "@/contracts/submission-media/profiles";
import { recordingProcessing } from "@/lib/media/audio-workflow.mjs";
import { recordingSelection } from "@/lib/media/preview-selection.mjs";
import { mediaMessage, type UploadState } from "@/lib/media/upload-contract";
import { activeMaster, currentMedia } from "@/lib/media/upload-progress.mjs";
import { mediaActor, mediaRpc } from "@/services/media/uploads";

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
      workingMaster?: string;
      status: string;
      problem?: string;
      review: "pending" | "approved" | "rejected" | null;
      waveformUrl?: string;
      player?: TrackPlayer;
    };

const uuid = z.string().uuid();

export async function getEditTrackMedia(trackId: string): Promise<EditTrackMedia> {
  let submission: string | undefined;
  try {
    const { client } = await mediaActor();
    const found = await client.rpc("media_upload_find", { p_track: trackId });
    if (found.error) return { kind: "unavailable" };
    if (found.data === null) return { kind: "legacy" };
    submission = uuid.parse(found.data);
    const state = await mediaRpc<UploadState>(client, "media_upload_read", { p_submission: submission });
    if (state.track_id !== trackId || state.submission_id !== submission) return { kind: "unavailable" };

    const active = activeMaster(state)?.asset;
    const { source, waveform, previews } = currentMedia(state);
    const generated = previews.findLast(asset => asset.state === "ready" &&
      uuid.safeParse(asset.id).success && Number.isSafeInteger(asset.duration_us) && asset.duration_us! > 0);
    const progress = recordingProcessing(state);
    const detail: Extract<EditTrackMedia, { kind: "managed" }> = {
      kind: "managed",
      submission,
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
      waveform?.kind !== "waveform" || waveform.state !== "ready" || !uuid.safeParse(waveform.id).success) return detail;

    const waveformUrl = `/api/media/${submission}/${waveform.id}`;
    const { start_ms, end_ms } = state.selection;
    const region = recordingSelection(duration, start_ms ?? 0, state.selection);
    if (start_ms !== region.startMs || end_ms !== region.endMs) return { ...detail, waveformUrl };
    return { ...detail, waveformUrl, player: {
      source: { id: source.id, kind: source.kind, state: source.state, duration_us: duration, accepted: source.accepted },
      waveformUrl,
      selection: { start_ms, end_ms },
      preview: generated && { id: generated.id, kind: generated.kind, state: generated.state, accepted: generated.accepted,
        duration_us: generated.duration_us, start_ms: generated.start_ms, end_ms: generated.end_ms, source_id: generated.source_id },
    } };
  } catch {
    return { kind: "unavailable", submission };
  }
}
