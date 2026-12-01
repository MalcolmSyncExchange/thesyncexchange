import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { artistFinanceHelp } from "@/components/artist/artist-finance-help";
import { ArtistInfo } from "@/components/artist/artist-info";
import styles from "@/components/finance/artist-finances.module.css";
import { formatMinor } from "@/lib/finance/accounting.mjs";
import { getArtistFinancialOverview } from "@/services/finance/artist-overview";

const balanceFields = [
  ["Unposted allocations", "pendingMinor"],
  ["Held or reserved", "heldMinor"],
  ["Paid to you", "paidMinor"]
] as const;

export function ArtistFinancePreviewLoading() {
  return <section className={styles.overview} aria-label="Finances preview" aria-busy="true">
    <h2 className={styles.overviewHeading}>Finances</h2>
    <p role="status" className="mt-4 text-sm">Loading recorded earnings…</p>
  </section>;
}

export async function ArtistFinancePreview() {
  const overview = await getArtistFinancialOverview().catch(() => null);
  return (
    <section className={styles.overview} aria-labelledby="dashboard-finances">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-1">
          <h2 id="dashboard-finances" className={styles.overviewHeading}>Finances</h2>
          <ArtistInfo label="About recorded earnings" onDark>{artistFinanceHelp.recorded}</ArtistInfo>
        </div>
        <Link className="inline-flex min-h-11 items-center gap-2 rounded-md border border-white/30 px-3 text-sm font-semibold hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          href="/artist/earnings">Open Finances <ArrowUpRight className="size-4" aria-hidden="true" /></Link>
      </div>

      {!overview || overview.state === "limited" || !overview.totals.length ? (
        <div className={styles.noBalance}>
          <strong>{!overview ? "Earnings temporarily unavailable" : overview.state === "limited" ? "All-transaction totals unavailable" : "No recorded earnings"}</strong>
          <p>{!overview ? "Try again from Finances." : overview.state === "limited" ? "View individual transactions in Finances." : "Your share of licensing transactions will appear here once it is recorded."}</p>
        </div>
      ) : overview.totals.map((amounts, index) => {
        const showHelp = index === 0;
        return (
          <div className={styles.currencyBalance} key={amounts.currency}>
            <div className={styles.balanceLead}>
              <span>Your net earnings{showHelp && <> <ArtistInfo label="About your net earnings" compact onDark>{artistFinanceHelp.earnedMinor}</ArtistInfo></>}</span>
              <strong className={styles.balanceAmount}>{formatMinor(amounts.earnedMinor, amounts.currency)}</strong>
            </div>
            <dl className={styles.balanceMetrics}>
              {balanceFields.map(([label, field]) => <div key={field}>
                <dt>{label}{showHelp && <> <ArtistInfo label={`About ${label.toLowerCase()}`} compact onDark>{artistFinanceHelp[field]}</ArtistInfo></>}</dt><dd>{formatMinor(amounts[field], amounts.currency)}</dd>
              </div>)}
            </dl>
          </div>
        );
      })}
    </section>
  );
}
