import "server-only";

import { z } from "zod";
import type { ArtistMediaAsset } from "@/contracts/submission-media/profiles";
import { consumeRateLimit } from "@/services/security/rate-limit";
import { mediaActor, mediaRpc, UploadError } from "./uploads";

const uuid = z.string().uuid();
const revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reserve"), submission: uuid, kind: z.enum(["source_master", "artwork"]),
    filename: z.string().min(1).max(255), bytes: z.number().int().positive().max(150_000_000),
    revision, key: uuid
  }).strict(),
  z.object({ action: z.enum(["destination", "observe"]), submission: uuid, asset: uuid }).strict(),
  z.object({ action: z.literal("preview"), submission: uuid, asset: uuid, start: z.number().int().min(0), end: z.number().int().positive().max(900_000), revision, key: uuid }).strict(),
  z.object({ action: z.literal("retry"), submission: uuid, asset: uuid, job: uuid, revision, key: uuid }).strict(),
  z.object({ action: z.literal("read"), submission: uuid }).strict(),
  z.object({ action: z.literal("commit"), submission: uuid, master: uuid, waveform: uuid, preview: uuid,
    artwork: uuid.nullable(), mode: z.enum(["draft", "review"]), revision, key: uuid }).strict(),
  z.object({ action: z.literal("abandon"), submission: uuid, asset: uuid, revision }).strict()
]);

/** Uses the authenticated owner client. Use the destination result only for the existing signed upload transport. */
export async function editTrackCandidateRequest(input: unknown) {
  const request = requestSchema.parse(input);
  const { client, user } = await mediaActor();
  if (request.action === "reserve") {
    if ((await consumeRateLimit("upload", user.id)).status !== "allowed") {
      throw new UploadError(429, "UPLOAD_RATE_LIMIT");
    }
    return mediaRpc<{ asset_id: string; revision: number; expires_at: string }>(client, "media_edit_candidate_reserve", {
      p_submission: request.submission, p_kind: request.kind, p_filename: request.filename,
      p_bytes: request.bytes, p_revision: request.revision, p_key: request.key
    });
  }
  if (request.action === "read") {
    return mediaRpc<{ submission_id: string; revision: number; candidates: {
      asset: ArtistMediaAsset; stale: boolean; waveform: ArtistMediaAsset | null; previews: ArtistMediaAsset[];
      jobs: { id: string; asset_id: string; state: string; retryable: boolean; attempt: number; max_attempts: number }[];
    }[] }>(client, "media_edit_candidate_read", { p_submission: request.submission });
  }
  if (request.action === "commit") {
    return mediaRpc<{ track_id: string; revision: number; mode: "draft" | "review"; review_id?: string }>(
      client, "media_edit_candidate_commit", {
        p_submission: request.submission, p_master: request.master, p_waveform: request.waveform,
        p_preview: request.preview, p_artwork: request.artwork, p_mode: request.mode,
        p_revision: request.revision, p_key: request.key
      });
  }
  if (request.action === "retry") {
    return mediaRpc<{ revision: number }>(client, "media_edit_candidate_retry", {
      p_submission: request.submission, p_asset: request.asset, p_job: request.job,
      p_revision: request.revision, p_key: request.key
    });
  }
  if (request.action === "preview") {
    return mediaRpc<{ asset_id: string; revision: number }>(client, "media_edit_candidate_preview", {
      p_submission: request.submission, p_asset: request.asset, p_start: request.start, p_end: request.end,
      p_revision: request.revision, p_key: request.key
    });
  }
  if (request.action === "abandon") {
    return mediaRpc<{ asset_id: string; status: "abandoned" }>(client, "media_edit_candidate_abandon", {
      p_submission: request.submission, p_asset: request.asset, p_revision: request.revision
    });
  }
  return mediaRpc<{ asset_id: string; state: string } | {
    asset_id: string; bucket: string; path: string; expires_at: string; maximum_bytes: number; upsert: false;
  }>(client, "media_edit_candidate_upload", {
    p_submission: request.submission, p_asset: request.asset, p_observe: request.action === "observe"
  });
}
