import "server-only";

import { z } from "zod";

import { verifyStripeSandboxPayout, type StripeSandboxPayout } from "@/lib/finance/stripe-sandbox-payout-proof";
import { getPayoutPilotScope } from "@/services/artist/payout-setup";
import { requireAccountScope } from "@/services/auth/authorization";
import { createAdminSupabaseClient } from "@/services/supabase/admin";

const configurationSchema = z.object({
  artistId: z.string().uuid(),
  orderId: z.string().uuid(),
  party: z.string().regex(/^[A-Za-z0-9_-]{2,100}$/),
  transferId: z.string().regex(/^tr_[A-Za-z0-9]+$/),
  payoutId: z.string().regex(/^po_[A-Za-z0-9]+$/),
  bankAccountId: z.string().regex(/^ba_[A-Za-z0-9]+$/),
  key: z.string().regex(/^rk_test_[A-Za-z0-9]+$/),
});

const sourceSchema = z.object({
  orderId: z.string().uuid(),
  platformId: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  chargeId: z.string().regex(/^ch_[A-Za-z0-9]+$/),
  chargeBalanceId: z.string().regex(/^txn_[A-Za-z0-9]+$/),
  paymentIntentId: z.string().regex(/^pi_[A-Za-z0-9]+$/),
  currency: z.literal("USD"),
  grossMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
  amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
});

const payoutReadSchema = z.object({
  status: z.string(),
  reconciliation_status: z.string().nullish(),
  balance_transaction: z.string().regex(/^txn_[A-Za-z0-9]+$/).nullish(),
});

export type SandboxPayoutTrace = StripeSandboxPayout & { orderId: string };

async function stripeRead(key: string, path: string, recipient?: string): Promise<unknown> {
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${key}`,
      "Stripe-Version": "2026-11-18.endive",
      ...(recipient ? { "Stripe-Account": recipient } : {}),
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Stripe sandbox payout evidence is unavailable.");
  return response.json();
}

export async function getSandboxPayoutTrace(): Promise<SandboxPayoutTrace | null> {
  if (process.env.TSE_PAYOUT_PROOF_ENABLED !== "true") return null;
  const settings = configurationSchema.safeParse({
    artistId: process.env.TSE_PAYOUT_PILOT_ARTIST_ID,
    orderId: process.env.TSE_PAYOUT_PROOF_ORDER_ID,
    party: process.env.TSE_PAYOUT_PROOF_PARTY_ID,
    transferId: process.env.TSE_PAYOUT_PROOF_TRANSFER_ID,
    payoutId: process.env.TSE_PAYOUT_PROOF_PAYOUT_ID,
    bankAccountId: process.env.TSE_PAYOUT_PROOF_BANK_ACCOUNT_ID,
    key: process.env.TSE_PAYOUT_PROOF_STRIPE_KEY,
  });
  if (!settings.success) return null;

  const { artistId, orderId, party, transferId, payoutId, bankAccountId, key } = settings.data;
  const pilot = getPayoutPilotScope(artistId);
  if (!pilot) return null;

  try {
    const { supabase, user } = await requireAccountScope("artist", artistId);
    const session = await supabase.rpc("auth_session_is_active").abortSignal(AbortSignal.timeout(3000));
    if (session.error || session.data !== true) return null;

    const admin = createAdminSupabaseClient();
    if (!admin) return null;
    type SourceClient = { rpc(name: string, args: Record<string, string>): {
      abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }>;
    } };
    const sourceResult = await (admin as unknown as SourceClient).rpc("read_sandbox_artist_payout_source", {
      p_artist: user.id, p_order: orderId, p_party: party,
    }).abortSignal(AbortSignal.timeout(3000));
    const source = sourceSchema.safeParse(sourceResult.data);
    if (sourceResult.error || !source.success || source.data.orderId !== orderId || source.data.platformId !== pilot.platformId) {
      return null;
    }

    const { chargeId, chargeBalanceId, paymentIntentId, currency, grossMinor, amountMinor } = source.data;
    try {
      const platform = z.object({ object: z.literal("account"), id: z.string() }).parse(await stripeRead(key, "/v1/account"));
      if (platform.id !== pilot.platformId) return { orderId, status: "unverified" };

      const [charge, transfer, payout] = await Promise.all([
        stripeRead(key, `/v1/charges/${chargeId}`),
        stripeRead(key, `/v1/transfers/${transferId}`),
        stripeRead(key, `/v1/payouts/${payoutId}`, pilot.recipientId),
      ]);
      const payoutRead = payoutReadSchema.parse(payout);
      const [payoutTransactions, payoutDebit] = payoutRead.status === "paid" && payoutRead.reconciliation_status === "completed" && payoutRead.balance_transaction
        ? await Promise.all([
          stripeRead(key, `/v1/balance_transactions?payout=${payoutId}&limit=3`, pilot.recipientId),
          stripeRead(key, `/v1/balance_transactions/${payoutRead.balance_transaction}`, pilot.recipientId),
        ])
        : [undefined, undefined];

      return { orderId, ...verifyStripeSandboxPayout({
        recipientId: pilot.recipientId, chargeId, chargeBalanceId, paymentIntentId, transferId, payoutId, bankAccountId, currency, grossMinor, amountMinor,
      }, { charge, transfer, payout, payoutTransactions, payoutDebit }) };
    } catch {
      return { orderId, status: "unverified" };
    }
  } catch {
    return null;
  }
}
