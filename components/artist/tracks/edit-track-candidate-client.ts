import type { ArtistMediaAsset } from "@/contracts/submission-media/profiles";
import { env } from "@/lib/env";
import { resumableUpload } from "@/lib/media/resumable-upload.mjs";
import { uploadRequestMessage } from "@/lib/media/submission-draft";
import { createBrowserSupabaseClient } from "@/services/supabase/client";

export type CandidateSource = "replacement" | "saved";
export type CandidateKind = "source_master" | "artwork";
export type CandidateJob = { id: string; asset_id: string; state: string; retryable: boolean; attempt: number; max_attempts: number };
export type Candidate = { asset: ArtistMediaAsset; stale: boolean; waveform: ArtistMediaAsset | null; previews: ArtistMediaAsset[]; jobs: CandidateJob[] };
export type SavedClipCandidate = {
  asset: ArtistMediaAsset;
  master_id: string;
  stale: boolean;
  job: Pick<CandidateJob, "id" | "state" | "retryable"> | null;
};
export type PublishedMediaDraft = {
  master: string;
  waveform: string;
  preview: string;
  artwork: string | null;
  start_ms: number;
  end_ms: number;
};
export type CandidateRead = {
  submission_id: string;
  revision: number;
  candidates: Candidate[];
  clip: SavedClipCandidate | null;
  published_replacement_review: "supported" | "unavailable";
  published_owner_draft: (PublishedMediaDraft & { stale: boolean }) | null;
};
export type UploadCapabilities = { drafts: boolean; uploads: boolean; processing: boolean };
export type UploadProgress = { bytes: number; total: number; stage: string };

type Revision = { revision: number };
type Operation = Revision & { key: string };
export type CandidateOperation = Operation & (
  | { action: "reserve"; kind: CandidateKind; filename: string; bytes: number }
  | { action: "preview"; source?: CandidateSource; asset: string; start: number; end: number }
  | { action: "retry"; source?: CandidateSource; asset: string; job: string }
  | { action: "commit"; source?: CandidateSource; master: string | null; waveform: string | null; preview: string | null; artwork: string | null; mode: "draft" | "review" }
);
export type CandidateCommand = CandidateOperation
  | { action: "read" }
  | { action: "observe" | "destination"; asset: string }
  | ({ action: "abandon"; source?: CandidateSource; asset: string } & Revision);

type Destination = Parameters<typeof resumableUpload>[0]["destination"];
type Observed = { asset_id: string; state: string };

export class CandidateRequestError extends Error {
  constructor(readonly status: number, readonly code: string, action: string) {
    super(code === "DRAFT_PROCESSING_ACTIVE" ? "Processing is still active. Check the staged media again when it finishes."
      : code === "PUBLISHED_REPLACEMENT_REVIEW_UNAVAILABLE" ? "Published replacement review is unavailable here. Save a private draft and contact THE SEC team."
      : uploadRequestMessage(code, action === "observe" ? "confirm" : action));
  }
}

async function request<T>(body: object, action: string, signal?: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(25_000);
  const response = await fetch("/api/media", {
    method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin",
    cache: "no-store", body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new CandidateRequestError(response.status, typeof result?.error === "string" ? result.error : "", action);
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("The media response could not be confirmed.");
  return result as T;
}

export function readUploadCapabilities(signal: AbortSignal) {
  return request<UploadCapabilities>({ action: "workspace_status" }, "workspace_status", signal);
}

export function candidateRequest<T>(submission: string, command: CandidateCommand, signal?: AbortSignal) {
  return request<T>({ action: "edit_candidate", request: { ...command, submission } }, command.action, signal);
}

export async function transferCandidate(
  submission: string, asset: string, file: File, resuming: boolean,
  signal: AbortSignal, onProgress: (progress: UploadProgress) => void,
) {
  if (resuming) {
    try {
      const observed = await candidateRequest<Observed>(submission, { action: "observe", asset }, signal);
      if (observed.asset_id !== asset) throw new Error("The stored file could not be matched to this reservation.");
      return;
    } catch (error) {
      // An incomplete object cannot be observed yet. Other failures require a status check.
      if (!(error instanceof CandidateRequestError) || error.code !== "CHECK_REQUIRED_FIELDS") throw error;
    }
  }
  const destination = await candidateRequest<Destination>(submission, { action: "destination", asset }, signal);
  if (destination.asset_id !== asset || destination.path.split("/")[1] !== submission) {
    throw new Error("The upload destination does not match this reservation.");
  }
  await resumableUpload({
    file, destination, projectUrl: env.supabaseUrl || "", signal,
    credential: async () => (await createBrowserSupabaseClient().auth.getSession()).data.session?.access_token,
    onStage: stage => onProgress({ bytes: 0, total: file.size, stage }),
    onProgress: (bytes, total, stage) => onProgress({ bytes, total, stage }),
  });
  onProgress({ bytes: file.size, total: file.size, stage: "Checking stored file" });
  const observed = await candidateRequest<Observed>(submission, { action: "observe", asset }, signal);
  if (observed.asset_id !== asset) throw new Error("The stored file could not be matched to this reservation.");
}
