import Link from "next/link";

import { ArtistInfo } from "@/components/artist/artist-info";
import { ArtistPageHeading } from "@/components/artist/artist-page-heading";
import { EmailSecurityForm } from "@/components/forms/account-security-form";
import { buttonVariants } from "@/components/ui/button";
import { env, hasSupabaseEnv } from "@/lib/env";
import { requireSession } from "@/services/auth/session";

export default async function ArtistAccountSecurityPage() {
  const user = await requireSession("artist");

  return (
    <div className="space-y-6">
      <ArtistPageHeading title="Account Security"
        description="Manage your sign-in email or request account recovery."
        info="Your sign-in email is private. Changes require your current password and email confirmation." />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6" aria-labelledby="security-email">
          <div>
            <h2 id="security-email" className="text-lg font-semibold">Sign-in Email</h2>
            <p className="mt-1 break-words text-sm text-muted-foreground">Signed in as {user.email}</p>
          </div>
          {hasSupabaseEnv && !env.demoMode ? <EmailSecurityForm /> : <p role="status" className="text-sm">Email changes are unavailable in this workspace.</p>}
        </section>
        <div className="space-y-4">
          <section className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-6" aria-labelledby="security-recovery">
            <h2 id="security-recovery" className="text-lg font-semibold">Password Recovery</h2>
            <p className="text-sm leading-6 text-muted-foreground">Request a password reset email when you need to recover access to your account.</p>
            <Link className={buttonVariants({ variant: "outline", className: "min-h-11" })} href="/forgot-password">
              Request a password reset
            </Link>
          </section>
          <section className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-6" aria-labelledby="security-verification">
            <div className="flex items-center gap-1"><h2 id="security-verification" className="text-lg font-semibold">Authenticator Verification</h2><ArtistInfo label="About authenticator verification" compact>An authenticator app gives you a short-lived code. Entering that code confirms you have access to the authenticator already linked to your account.</ArtistInfo></div>
            <p className="text-sm leading-6 text-muted-foreground">If your account already uses an authenticator, continue to the verification screen.</p>
            <Link className={buttonVariants({ variant: "outline", className: "min-h-11" })} href="/account/security">Open verification</Link>
          </section>
        </div>
      </div>
    </div>
  );
}
