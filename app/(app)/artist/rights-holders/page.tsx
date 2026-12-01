import { ArrowUpRight, Music2 } from "lucide-react";
import Link from "next/link";

import { ArtistActivityOverview } from "@/components/artist/artist-activity-overview";
import styles from "@/components/artist/artist-activity.module.css";
import { ArtistInfo } from "@/components/artist/artist-info";
import { ArtistPageHeading } from "@/components/artist/artist-page-heading";
import financeStyles from "@/components/finance/artist-finances.module.css";
import { formatEnumLabel } from "@/lib/utils";
import { getArtistWorkspaceData } from "@/services/artist/queries";
import { requireSession } from "@/services/auth/session";

export default async function RightsHoldersPage() {
  const user = await requireSession("artist");
  const workspace = await getArtistWorkspaceData(user.id, { requireSuccessfulTrackRead: true }).catch(() => null);
  const tracks = workspace?.tracks ?? [];
  const withDeclarations = tracks.filter(track => track.rights_holders.length > 0).length;
  const metrics = workspace ? [
    { label: "Tracks listed", value: tracks.length },
    ...(tracks.length ? [
      { label: "With declarations", value: withDeclarations, help: "Listed tracks with at least one declared rights-holder entry. A declaration can be incomplete or unverified." },
      { label: "Without declarations", value: tracks.length - withDeclarations, help: "Listed tracks with zero declared rights-holder entries. A track can have rights holders even when no one has been listed yet." },
    ] : []),
  ] : undefined;

  return (
    <div className={financeStyles.page}>
      <ArtistPageHeading className={financeStyles.pageHeader} title="Rights Holders"
        description="Check ownership by track and open rights review for individual recordings and compositions."
        info="Master rights cover the recording. Publishing rights cover the underlying composition. The two rights can belong to different people."
        action={
          <Link className={financeStyles.outlineButton} href="/artist/profile#rights-declarations">
            Edit Account Declarations <ArrowUpRight aria-hidden="true" />
          </Link>
        } />
      <ArtistActivityOverview title="Track Declarations" metrics={metrics}>
        {!workspace ? (
          <>
            <h3>Rights holders temporarily unavailable</h3>
            <p role="status">We couldn’t load your track declarations.</p>
            <a href="/artist/rights-holders" className={styles.heroAction}>Check again</a>
          </>
        ) : !tracks.length ? (
          <>
            <h3>Prepare your ownership information</h3>
            <p>Gather each holder’s name and percentage separately for the master recording and composition.</p>
            <Link className={styles.heroAction} href="/artist/rights">Open Rights Review <ArrowUpRight size={15} aria-hidden="true" /></Link>
          </>
        ) : null}
      </ArtistActivityOverview>
      {tracks.length > 0 && (
        <section className={financeStyles.activity} aria-labelledby="rights-by-track">
          <header className={financeStyles.activityHeading}>
            <div className={financeStyles.sectionHeading}>
              <div className="flex flex-wrap items-center gap-1">
                <h2 id="rights-by-track">Rights by Track</h2>
                <ArtistInfo label="About declared splits" compact>A declared split is the ownership percentage reported for a holder. It can be incomplete and does not mean the rights have been verified or cleared for licensing.</ArtistInfo>
              </div>
              <p>Open a track to check master and publishing splits and supporting evidence.</p>
            </div>
          </header>
          <ul className={styles.recordList} role="list">
            {tracks.map(track => (
              <li key={track.id}>
                <div className={styles.trackHeader}>
                  <div className={`${styles.identity} items-center`}>
                    <span className={financeStyles.trackIcon}><Music2 aria-hidden="true" /></span>
                    <h3>{track.title}</h3>
                  </div>
                  <Link className={financeStyles.outlineButton}
                    aria-label={`Review rights for ${track.title}`} href={`/artist/rights?track=${encodeURIComponent(track.id)}`}>
                    Review Rights <ArrowUpRight aria-hidden="true" />
                  </Link>
                </div>
                {track.rights_holders.length ? (
                  <ul className={styles.holders}>
                    {track.rights_holders.map(holder => (
                      <li key={holder.id} className={styles.holder}>
                        <h4>{holder.name}</h4>
                        <p>{formatEnumLabel(holder.role_type)}</p>
                        <p><strong>{holder.ownership_percent}%</strong> declared</p>
                      </li>
                    ))}
                  </ul>
                ) : <p className={`${styles.holders} ${styles.secondary} ${styles.emptyTrack}`}>No recorded holder declarations for this track.</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
