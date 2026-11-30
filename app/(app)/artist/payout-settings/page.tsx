import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Building2, CircleCheck, Clock3, Info, Mail, ShieldCheck } from "lucide-react";

import financeStyles from "@/components/finance/artist-finances.module.css";
import { getArtistFinance } from "@/services/artist/finance";
import { getPayoutSetup, type PayoutSetupStatus } from "@/services/artist/payout-setup";
import { requireSession } from "@/services/auth/session";

import { startPayoutSetup } from "./actions";
import styles from "./payout-settings.module.css";

export const dynamic = "force-dynamic";

const setupCopy: Record<PayoutSetupStatus, { title: string; detail: string; label: string }> = {
  unavailable: {
    title: "Payout setup isn’t available yet",
    detail: "When setup opens for your account, you’ll verify your identity and add a bank account through Stripe.",
    label: "Unavailable",
  },
  status_unavailable: {
    title: "Setup status is temporarily unavailable",
    detail: "We couldn’t check your setup with Stripe. Please refresh this page to try again.",
    label: "Try again shortly",
  },
  action_required: {
    title: "Complete your payout setup",
    detail: "Continue to Stripe to submit the information it needs. When you return, we’ll check your status.",
    label: "Action required",
  },
  in_review: {
    title: "Stripe is reviewing your information",
    detail: "Check back here for the latest status.",
    label: "In review",
  },
  setup_complete: {
    title: "Stripe setup is complete",
    detail: "Stripe has enabled transfers for this sandbox account.",
    label: "Setup complete",
  },
  restricted: {
    title: "Stripe has restricted setup",
    detail: "Contact The Sync Exchange for help with this pilot account.",
    label: "Restricted",
  },
};

type PageProps = { searchParams: Promise<{ setup?: string | string[] }> };

export default async function PayoutSettingsPage({ searchParams }: PageProps) {
  const user = await requireSession("artist");
  const [finance, { status, sandboxBankReady }, { setup }] = await Promise.all([
    getArtistFinance(user.id),
    getPayoutSetup(user.id),
    searchParams,
  ]);
  const information = setupCopy[status];
  const StatusIcon = status === "setup_complete" ? CircleCheck : status === "in_review" ? Clock3 : ShieldCheck;
  const recoveryNotice = status === "action_required" && setup === "expired"
    ? "Your Stripe link expired. Continue below to get a fresh link."
    : status === "action_required" && setup === "try-again"
      ? "We couldn’t open Stripe setup. Try again when you’re ready."
      : null;

  return (
    <div className={financeStyles.page}>
      <Link href="/artist/earnings" className={styles.backLink}>
        <ArrowLeft aria-hidden="true" /> Finances
      </Link>
      <header className={financeStyles.pageHeader}>
        <div>
          <h1>Payout settings</h1>
          <p>Set up and verify how you’ll receive licensing earnings.</p>
        </div>
      </header>

      <section className={`${financeStyles.overview} ${styles.setupCard}`} aria-labelledby="payout-setup-title">
        <div className={styles.setupHeader}>
          <span className={styles.heroIcon}><StatusIcon aria-hidden="true" /></span>
          <span className={styles.status}>{information.label}</span>
        </div>
        <div className={styles.setupContent}>
          <h2 id="payout-setup-title">{information.title}</h2>
          <p>{information.detail}</p>
        </div>
        {recoveryNotice && <p className={styles.recoveryNotice} role="status">{recoveryNotice}</p>}
        {status === "action_required" && (
          <div className={styles.setupAction}>
            <form action={startPayoutSetup}>
              <button className={styles.primaryButton} type="submit">
                Continue to Stripe <ArrowUpRight aria-hidden="true" />
              </button>
            </form>
            <span>Use test details during the sandbox pilot.</span>
          </div>
        )}
      </section>

      <div className={styles.detailsGrid}>
        <section className={styles.detailCard} aria-labelledby="bank-payout-heading">
          <div className={styles.detailTitle}>
            <span className={styles.detailIcon}><Building2 aria-hidden="true" /></span>
            <h2 id="bank-payout-heading">Bank payouts</h2>
          </div>
          <p className={styles.primaryDetail}>{sandboxBankReady ? "Sandbox ready" : "Unavailable"}</p>
          <p>{sandboxBankReady ? "Stripe confirmed payout capability in test mode. Live bank payouts are unavailable." :
            "Check Finances for your recorded licensing earnings and statements."}</p>
        </section>

        <section className={styles.detailCard} aria-labelledby="payout-contact-heading">
          <div className={styles.detailTitle}>
            <span className={styles.detailIcon}><Mail aria-hidden="true" /></span>
            <h2 id="payout-contact-heading">Payout contact</h2>
          </div>
          <p className={styles.primaryDetail}>{finance.payout_email || "No email on file"}</p>
          <p>This is the payout contact email saved in your TSE account.</p>
        </section>
      </div>

      <div className={styles.notice}>
        <Info aria-hidden="true" />
        <p>Stripe collects bank and identity details on its own site.</p>
      </div>
    </div>
  );
}
