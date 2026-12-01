import Link from "next/link";

import { ArtistInfo } from "@/components/artist/artist-info";
import { ArtistPageHeading } from "@/components/artist/artist-page-heading";
import { buttonVariants } from "@/components/ui/button";
import { getArtistFinance } from "@/services/artist/finance";
import { requireSession } from "@/services/auth/session";

export default async function PayoutSettingsPage() {
  const user = await requireSession("artist");
  const finance = await getArtistFinance(user.id).catch(() => null);

  return (
    <div className="space-y-6">
      <ArtistPageHeading title="Payout Settings"
        description="Review payout availability and the private contact details on file."
        info="Recorded licensing earnings are reported in Finances. Payout eligibility is verified separately from those records."
        action={<Link className={buttonVariants({ variant: "outline", className: "min-h-11" })} href="/artist/earnings">Open Finances</Link>} />

      <section aria-labelledby="payout-availability" className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
        <h2 id="payout-availability" className="text-lg font-semibold">Payout Availability</h2>
        <dl className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <dt className="font-medium"><span>Transfer Setup</span> <ArtistInfo label="About transfer setup" compact>A transfer moves funds to a connected payout account. Setup can require identity or business verification. A transfer is separate from a bank payout.</ArtistInfo></dt>
            <dd className="text-sm text-muted-foreground"><strong className="text-foreground">Unavailable.</strong> Verification and bank setup are closed in this workspace.</dd>
          </div>
          <div className="space-y-2">
            <dt className="font-medium"><span>Sandbox Bank Payouts</span> <ArtistInfo label="About sandbox bank payouts" compact>A sandbox is a test environment. A test payout can simulate the steps of sending funds to a bank without moving real money.</ArtistInfo></dt>
            <dd className="text-sm text-muted-foreground"><strong className="text-foreground">Unavailable here.</strong> This workspace does not report test bank capability.</dd>
          </div>
          <div className="space-y-2">
            <dt className="font-medium"><span>Live Bank Payouts</span> <ArtistInfo label="About live bank payouts" compact>A live bank payout moves real money from a payout account to your bank. It is unavailable here. Recorded earnings do not establish payout eligibility.</ArtistInfo></dt>
            <dd className="text-sm text-muted-foreground"><strong className="text-foreground">Unavailable.</strong></dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="payout-contact" className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
        <h2 id="payout-contact" className="text-lg font-semibold">Payout Contact</h2>
        {finance ? (
          <dl className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <dt className="text-sm text-muted-foreground">Payout email</dt>
              <dd className="break-words font-medium">{finance.payout_email || "No email on file"}</dd>
            </div>
            <div className="min-w-0 space-y-1">
              <dt className="text-sm text-muted-foreground">Tax or entity name</dt>
              <dd className="break-words font-medium">{finance.legal_entity || "No name on file"}</dd>
            </div>
          </dl>
        ) : (
          <div>
            <p role="status" className="text-sm text-muted-foreground">Payout contact details are temporarily unavailable.</p>
            <a href="/artist/payout-settings" className="inline-flex min-h-11 items-center underline">Check again</a>
          </div>
        )}
      </section>
    </div>
  );
}
