import Link from "next/link";

import { ArtistPageHeading } from "@/components/artist/artist-page-heading";
import { buttonVariants } from "@/components/ui/button";
import { formatEnumLabel } from "@/lib/utils";
import { getArtistWorkspaceData } from "@/services/artist/queries";
import { requireSession } from "@/services/auth/session";

export default async function RightsHoldersPage() {
  const user = await requireSession("artist");
  const workspace = await getArtistWorkspaceData(user.id, { requireSuccessfulTrackRead: true }).catch(() => null);

  return (
    <div className="space-y-6">
      <ArtistPageHeading title="Rights Holders"
        description="Review recorded ownership declarations and open the rights workspace for each track."
        info="Master rights cover the recording. Publishing rights cover the underlying composition. A declared split does not establish verification or licensing clearance." />
      <section className="grid gap-3 sm:grid-cols-2" aria-label="Rights categories">
        <div className="rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">Master Recording</h2>
          <p className="mt-1 text-sm text-muted-foreground">Ownership of the recorded performance and master audio.</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">Composition and Publishing</h2>
          <p className="mt-1 text-sm text-muted-foreground">Ownership of the composition, including music and lyrics.</p>
        </div>
      </section>
      {!workspace ? (
        <section role="status" className="space-y-2 rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">Rights holders temporarily unavailable</h2>
          <a href="/artist/rights-holders" className="inline-flex min-h-11 items-center underline">Check again</a>
        </section>
      ) : !workspace.tracks.length ? (
        <section className="space-y-3 rounded-xl border border-dashed border-border bg-card p-5">
          <h2 className="text-lg font-semibold">Prepare your ownership information</h2>
          <p className="max-w-prose text-sm leading-6 text-muted-foreground">Gather each holder’s name and declared percentage for the recording and composition separately. Track-level declarations will appear here as your catalog develops.</p>
          <Link className={buttonVariants({ variant: "outline", className: "min-h-11" })} href="/artist/rights">Open Rights Review</Link>
        </section>
      ) : (
        <section className="space-y-3" aria-labelledby="rights-by-track">
          <h2 id="rights-by-track" className="text-lg font-semibold">Declarations by Track</h2>
          <ul className="space-y-3">
            {workspace.tracks.map(track => (
              <li key={track.id} className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="min-w-0 break-words font-semibold">{track.title}</h3>
                  <Link className={buttonVariants({ variant: "outline", className: "min-h-11" })}
                    aria-label={`Review rights for ${track.title}`} href={`/artist/rights?track=${encodeURIComponent(track.id)}`}>Review rights</Link>
                </div>
                {track.rights_holders.length ? (
                  <ul className="mt-3 divide-y divide-border border-t border-border">
                    {track.rights_holders.map(holder => (
                      <li key={holder.id} className="grid gap-2 py-3 text-sm sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
                        <p className="break-words font-medium">{holder.name}</p>
                        <p className="break-words text-muted-foreground">{formatEnumLabel(holder.role_type)}</p>
                        <p><span className="font-semibold tabular-nums">{holder.ownership_percent}%</span> <span className="text-muted-foreground">declared</span></p>
                      </li>
                    ))}
                  </ul>
                ) : <p className="mt-2 text-sm text-muted-foreground">No recorded holder declarations for this track.</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
