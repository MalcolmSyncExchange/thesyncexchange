import { notFound } from "next/navigation";

import { getEditTrackMedia } from "@/components/artist/tracks/edit-track-media-data";
import { SubmitMusicForm } from "@/components/forms/submit-music-form";
import { getArtistTrackBySlug } from "@/services/artist/queries";
import { requireSession } from "@/services/auth/session";

export default async function ArtistTrackEditPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const user = await requireSession("artist");
  const track = await getArtistTrackBySlug(user.id, slug);
  if (!track) notFound();
  const media = await getEditTrackMedia(track.id);
  return (
    <div className="mx-auto min-w-0 max-w-6xl pt-2">
      <SubmitMusicForm mode="edit" track={track} editMedia={media} />
    </div>
  );
}
