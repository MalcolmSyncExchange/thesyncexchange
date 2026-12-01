import "server-only";

import { z } from "zod";
import type { ArtistMediaAsset } from "@/contracts/submission-media/profiles";
import type { Database } from "@/types/database";
import { mediaActor, mediaRpc } from "./uploads";

type MediaPackage = {
  master: ArtistMediaAsset | null;
  waveform: ArtistMediaAsset | null;
  preview: ArtistMediaAsset | null;
  artwork: ArtistMediaAsset | null;
};

export type EditTrackMediaSnapshot = { status: "unlinked" } | {
  status: "linked";
  submission_id: string;
  revision: number;
  track_status: Database["public"]["Enums"]["track_status"];
  review_pending: boolean;
  managed: { master: boolean; preview: boolean; artwork: boolean };
  saved: MediaPackage & { selection: { start_ms: number; end_ms: number } | null };
  active: MediaPackage;
};

/** Owner-only metadata. Playback still requires the corresponding private endpoint. */
export async function readEditTrackMediaSnapshot(trackId: string): Promise<EditTrackMediaSnapshot> {
  const id = z.string().uuid().parse(trackId);
  const { client } = await mediaActor();
  return mediaRpc<EditTrackMediaSnapshot>(client, "media_edit_track_snapshot", { p_track: id });
}
