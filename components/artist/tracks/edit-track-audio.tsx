"use client";

import { ArrowUpRight, FileClock, Headphones, Image as ArtworkIcon, LockKeyhole } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { ArtistInfo } from "@/components/artist/artist-info";
import { EditTrackStagedMedia } from "./edit-track-staged-media";
import type { EditTrackMedia } from "./edit-track-media-data";
import { RecordingPlayer } from "@/components/audio/recording-player";
import { ValidatedWaveform } from "@/components/audio/validated-waveform";
import { Button } from "@/components/ui/button";
import { DomainStatus } from "@/components/ui/domain-status";

type Props = {
  media: EditTrackMedia;
  legacyMaster: boolean;
  savedBuyerClip: boolean;
  buyerPreviewHref: string;
  workspace?: string;
  hasUnsavedDetails: boolean;
  savingDetails: boolean;
  onMediaRequestPending: (value: boolean) => void;
  artwork: ReactNode;
  legacyMasterPicker?: ReactNode;
  legacyOptions?: ReactNode;
  onNavigate: (event: { preventDefault(): void }) => void;
};

const mediaReviewLabels = {
  pending: "Audio review pending",
  approved: "Last audio review approved",
  rejected: "Last audio review requested changes",
};

function regionTime(ms: number) {
  return `${Math.floor(ms / 60_000)}:${((ms % 60_000) / 1_000).toFixed(3).padStart(6, "0")}`;
}

export function EditTrackAudio({ media, legacyMaster, savedBuyerClip, buyerPreviewHref, workspace, hasUnsavedDetails, savingDetails, onMediaRequestPending, artwork, legacyMasterPicker, legacyOptions, onNavigate }: Props) {
  const player = media.kind === "managed" ? media.player : undefined;

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]">
      <div className="min-w-0 space-y-4">
        <section aria-labelledby="edit-private-master" className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-48">
              <div className="flex flex-wrap items-center gap-1">
                <LockKeyhole aria-hidden="true" className="mr-1 size-4 text-accent" />
                <h3 id="edit-private-master" className="font-semibold">Private master recording</h3>
                <ArtistInfo label="About private master recording" compact>The master is the full sound recording. Only authorized workflows can play it. Buyers hear a separate clip.</ArtistInfo>
              </div>
              <p className="mt-1 break-words text-sm text-muted-foreground">
                {media.kind === "managed" ? (media.workingMaster ? `Working master: ${media.workingMaster}` : "Choose a recording in the audio workspace.")
                  : legacyMaster ? "A private source is saved on this track." : "A private source is needed to complete this track."}
              </p>
            </div>
            {workspace && (
              <Button asChild variant="outline" size="lg" className="max-w-full whitespace-normal px-3">
                <Link href={workspace} onNavigate={onNavigate}>
                  Manage private audio <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
                </Link>
              </Button>
            )}
          </div>
          {media.kind === "managed" ? (
            <>
              <div className="flex flex-wrap gap-2">
                <DomainStatus>{media.status}</DomainStatus>
                {media.review && <DomainStatus tone={media.review === "approved" ? "success" : "warning"}>{mediaReviewLabels[media.review]}</DomainStatus>}
              </div>
              {media.savedMaster &&
                <p className="flex items-start gap-2 break-all text-xs text-muted-foreground">
                  <FileClock aria-hidden="true" className="mt-0.5 size-4 shrink-0" /> Saved master retained: {media.savedMaster}
                </p>}
              {media.problem && <p role="status" className="text-sm text-muted-foreground">{media.problem}</p>}
              {player ? (
                <RecordingPlayer key={player.source.id} submission={media.submission} {...player} readOnly preauthorize={false}
                  previewLabels={{ region: "working region", generated: "generated clip" }} />
              ) : media.waveformUrl ? (
                <div className="space-y-2">
                  <ValidatedWaveform url={media.waveformUrl} format="master" label="Full recording waveform" showPlayhead={false} />
                  <p className="text-sm text-muted-foreground">Choose a preview region in the audio workspace to audition it here.</p>
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
                  {media.review === "pending" ? "The waveform is unavailable here. Track your current audio review in the audio workspace."
                    : "The waveform is unavailable here. Check the upload or retry processing in the audio workspace."}
                </p>
              )}
            </>
          ) : (
            <p className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
              {media.kind === "unavailable" ? "Managed audio status is unavailable. Track-file replacement is disabled until the status can be verified."
                : "This track has no managed waveform. You can attach an existing waveform with the track-file controls."}
            </p>
          )}
          {legacyMasterPicker}
          {workspace && (
            <p className="text-sm leading-5 text-muted-foreground">
              {media.kind === "managed" && media.review === "pending"
                ? "Replacement and preview changes are locked during audio review."
                : media.kind === "managed" ? "Use Staged media below for a replacement draft, or open the audio workspace for the saved package."
                : "Open the audio workspace to check the saved package and available actions."}
            </p>
          )}
        </section>

        <section aria-labelledby="edit-buyer-clip" className="space-y-3 rounded-xl border border-border p-4">
          <div className="flex flex-wrap items-center gap-1">
            <Headphones aria-hidden="true" className="mr-1 size-4 text-accent" />
            <h3 id="edit-buyer-clip" className="font-semibold">Buyer preview</h3>
            <ArtistInfo label="About Buyer preview audio" compact>The preview is the excerpt buyers can hear after publication. Choosing or auditioning a region in the audio workspace does not publish it.</ArtistInfo>
          </div>
          {player && (
            <div className="space-y-2">
              <p className="text-xs font-semibold">Last saved working preview region</p>
              <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted/40 p-3 text-sm" aria-label="Last saved working preview region">
                {[
                  { label: "Start", value: player.selection.start_ms },
                  { label: "End", value: player.selection.end_ms },
                  { label: "Duration", value: player.selection.end_ms - player.selection.start_ms },
                ].map(({ label, value }) => (
                  <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-semibold tabular-nums">{regionTime(value)}</dd></div>
                ))}
              </dl>
              <p className="text-xs text-muted-foreground">Use Staged media to choose a new clip. The saved Buyer clip appears below.</p>
            </div>
          )}
          {media.kind === "managed" && (
            <p className="text-sm text-muted-foreground">
              {player?.preview ? "A generated clip matches the last saved working region. Listen above to audition that clip."
                : "A matching generated clip is unavailable. Check preview selection and processing in the audio workspace."}
            </p>
          )}
          {savedBuyerClip ? (
            <Button asChild variant="outline" size="lg" className="max-w-full whitespace-normal px-3">
              <Link href={buyerPreviewHref} onNavigate={onNavigate}>Open saved Buyer Preview <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" /></Link>
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">This track has no saved Buyer Preview.</p>
          )}
        </section>
        {media.kind === "managed" && <EditTrackStagedMedia key={media.submission} submission={media.submission}
          eligible={media.canStage} savedClipSource={media.savedClipSource} hasUnsavedDetails={hasUnsavedDetails} savingDetails={savingDetails} onMediaRequestPending={onMediaRequestPending} onNavigate={onNavigate} />}
        {legacyOptions && (
          <details className="rounded-xl border border-border p-4">
            <summary className="min-h-8 cursor-pointer font-semibold">Track-file uploads</summary>
            <p className="mt-1 text-sm text-muted-foreground">These files are saved with Edit Track.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">{legacyOptions}</div>
          </details>
        )}
      </div>
      <section aria-labelledby="edit-cover-artwork" className="min-w-0 space-y-3 self-start rounded-xl border border-border p-4">
        <div className="flex items-center gap-2">
          <ArtworkIcon aria-hidden="true" className="size-4 text-accent" />
          <h3 id="edit-cover-artwork" className="font-semibold">Cover artwork</h3>
        </div>
        {artwork}
        {media.kind === "managed" && media.savedArtwork &&
          <p className="break-words text-xs text-muted-foreground">Saved managed artwork: {media.savedArtwork}</p>}
        {workspace && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {media.kind === "managed" && media.review === "pending"
                ? "Managed artwork changes are handled in the audio workspace after review."
                : "Open the audio workspace for managed artwork status and available actions."}
            </p>
            <Button asChild variant="outline" size="lg" className="max-w-full whitespace-normal px-3">
              <Link href={workspace} onNavigate={onNavigate}>
                {media.kind === "managed" && media.review === "pending" ? "View audio review" : "Manage artwork"}
                <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
              </Link>
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
