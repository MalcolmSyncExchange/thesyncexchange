import { findTrackUpload } from "@/services/media/uploads";
import { notFound } from "next/navigation";

import { SubmitMusicForm } from "@/components/forms/submit-music-form";
import { getArtistTrackBySlug } from "@/services/artist/queries";
import { requireSession } from "@/services/auth/session";

export default async function ArtistTrackEditPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const user = await requireSession("artist");
  const track = await getArtistTrackBySlug(user.id, slug);
  if (!track) notFound();
  const mediaSubmission = await findTrackUpload(track.id);
  return (
    <div className="mx-auto min-w-0 max-w-6xl pt-2">
      <SubmitMusicForm mode="edit" track={track} managedAudioHref={mediaSubmission ? `/artist/uploads?draft=${mediaSubmission}` : undefined} />
    </div>
  );
}
