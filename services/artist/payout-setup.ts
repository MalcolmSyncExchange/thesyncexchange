import "server-only";

import { z } from "zod";

import { env, getDeploymentTarget } from "@/lib/env";
import { requireAccountScope } from "@/services/auth/authorization";

export const payoutSettingsPath = "/artist/payout-settings";

export type PayoutSetupStatus =
  | "unavailable"
  | "status_unavailable"
  | "action_required"
  | "in_review"
  | "setup_complete"
  | "restricted";

export type PayoutSetup = {
  status: PayoutSetupStatus;
  sandboxBankReady: boolean;
};

const configuration = z.object({
  artist: z.string().uuid(),
  platform: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  recipient: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  secret: z.string().regex(/^(?:sk|rk)_test_[A-Za-z0-9]+$/),
  origin: z.string(),
});

type Pilot = z.infer<typeof configuration>;

function getPilot(artistId: string): Pilot | null {
  if (process.env.TSE_PAYOUT_PILOT_ENABLED !== "true" || getDeploymentTarget() !== "preview" || env.demoMode) {
    return null;
  }
  const result = configuration.safeParse({
    artist: process.env.TSE_PAYOUT_PILOT_ARTIST_ID,
    platform: process.env.TSE_PAYOUT_PILOT_PLATFORM_ID,
    recipient: process.env.TSE_PAYOUT_PILOT_RECIPIENT_ID,
    secret: process.env.TSE_PAYOUT_PILOT_STRIPE_KEY,
    origin: env.configuredAppUrl,
  });
  if (!result.success || result.data.artist !== artistId || result.data.platform === result.data.recipient) {
    return null;
  }
  try {
    const origin = new URL(result.data.origin);
    if (origin.protocol !== "https:" || origin.href !== `${origin.origin}/` ||
        origin.hostname === "thesyncexchange.com" || origin.hostname.endsWith(".thesyncexchange.com")) {
      return null;
    }
    return { ...result.data, origin: origin.origin };
  } catch {
    return null;
  }
}

export function getPayoutPilotScope(artistId: string) {
  const pilot = getPilot(artistId);
  return pilot && { platformId: pilot.platform, recipientId: pilot.recipient };
}

const apiVersion = "2026-11-18.endive";

async function stripeRequest(pilot: Pilot, path: string, body?: URLSearchParams): Promise<unknown> {
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${pilot.secret}`,
      "Stripe-Version": apiVersion,
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Stripe payout setup request failed.");
  return response.json();
}

const platformSchema = z.object({ object: z.literal("account"), id: z.string() });
const deadlines = z.enum(["currently_due", "past_due", "eventually_due"]);
const capabilityStatus = z.enum(["active", "pending", "restricted", "unsupported", "rejected"]);
const recipientSchema = z.object({
  id: z.string(),
  object: z.literal("v2.core.account"),
  livemode: z.literal(false),
  closed: z.boolean().nullish(),
  dashboard: z.literal("express"),
  applied_configurations: z.tuple([z.literal("recipient")]),
  defaults: z.object({
    responsibilities: z.object({ fees_collector: z.literal("application"), losses_collector: z.literal("application") }),
  }),
  configuration: z.object({
    recipient: z.object({
      capabilities: z.object({
        stripe_balance: z.object({
          payouts: z.object({ status: capabilityStatus }).nullish(),
          stripe_transfers: z.object({
            status: capabilityStatus,
            status_details: z.array(z.object({ resolution: z.string().nullish() })).optional(),
          }),
        }),
      }),
    }),
  }),
  requirements: z.object({
    entries: z.array(z.object({ minimum_deadline: z.object({ status: deadlines }).nullish() })),
  }),
});

async function readRecipient(pilot: Pilot): Promise<PayoutSetup> {
  const platform = platformSchema.parse(await stripeRequest(pilot, "/v1/account"));
  if (platform.id !== pilot.platform) throw new Error("Unexpected Stripe platform.");

  const query = new URLSearchParams({
    "include[0]": "configuration.recipient",
    "include[1]": "defaults",
    "include[2]": "requirements",
  });
  const account = recipientSchema.parse(await stripeRequest(pilot, `/v2/core/accounts/${pilot.recipient}?${query}`));
  if (account.id !== pilot.recipient) throw new Error("Unexpected Stripe recipient.");
  const { stripe_transfers: transfers, payouts } = account.configuration.recipient.capabilities.stripe_balance;
  if (account.closed || transfers.status === "rejected" || transfers.status === "unsupported") {
    return { status: "restricted", sandboxBankReady: false };
  }
  const informationDue = account.requirements.entries.some(({ minimum_deadline }) =>
    minimum_deadline?.status === "currently_due" || minimum_deadline?.status === "past_due",
  ) || transfers.status_details?.some(({ resolution }) => resolution === "provide_info");
  if (informationDue) return { status: "action_required", sandboxBankReady: false };
  if (transfers.status === "active") return { status: "setup_complete", sandboxBankReady: payouts?.status === "active" };
  return { status: transfers.status === "pending" ? "in_review" : "restricted", sandboxBankReady: false };
}

async function hasActiveArtistSession(artistId: string) {
  const { supabase } = await requireAccountScope("artist", artistId);
  const active = await supabase.rpc("auth_session_is_active").abortSignal(AbortSignal.timeout(3000));
  return !active.error && active.data === true;
}

export async function getPayoutSetup(artistId: string): Promise<PayoutSetup> {
  try {
    const pilot = getPilot(artistId);
    if (pilot && await hasActiveArtistSession(artistId)) return await readRecipient(pilot);
    return { status: "unavailable", sandboxBankReady: false };
  } catch {
    return { status: "status_unavailable", sandboxBankReady: false };
  }
}

const linkSchema = z.object({
  object: z.literal("account_link"),
  expires_at: z.number().int().positive(),
  url: z.string(),
});

export async function createPayoutSetupLink(artistId: string): Promise<string | null> {
  try {
    const pilot = getPilot(artistId);
    if (!pilot || !(await hasActiveArtistSession(artistId)) || (await readRecipient(pilot)).status !== "action_required") return null;
    // The v1 endpoint supports a dedicated Account Links grant for this v2 Express recipient.
    const link = linkSchema.parse(await stripeRequest(pilot, "/v1/account_links", new URLSearchParams({
      account: pilot.recipient,
      type: "account_onboarding",
      refresh_url: `${pilot.origin}${payoutSettingsPath}?setup=expired`,
      return_url: `${pilot.origin}${payoutSettingsPath}?setup=returned`,
    })));
    const url = new URL(link.url);
    const expressLink = new RegExp(`^/setup/e/${pilot.recipient}/[A-Za-z0-9_-]+$`);
    if (link.expires_at <= Date.now() / 1000 || url.origin !== "https://connect.stripe.com" ||
        url.username || url.password || url.search || url.hash || !expressLink.test(url.pathname)) {
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}
