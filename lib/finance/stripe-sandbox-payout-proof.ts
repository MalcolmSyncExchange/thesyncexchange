import { z } from "zod";

export type StripeSandboxPayoutExpectation = {
  recipientId: string;
  chargeId: string;
  chargeBalanceId: string;
  paymentIntentId: string;
  transferId: string;
  payoutId: string;
  bankAccountId: string;
  currency: string;
  grossMinor: string;
  amountMinor: string;
};

export type StripeSandboxPayoutEvidence = {
  charge: unknown;
  transfer: unknown;
  payout: unknown;
  payoutTransactions?: unknown;
  payoutDebit?: unknown;
};

export type StripeSandboxPayout = {
  status: "pending" | "in_transit" | "paid" | "failed" | "canceled" | "reconciling" | "unverified";
  amountMinor?: string;
  currency?: string;
  arrivalDate?: string;
};

const minorUnits = z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number).pipe(z.int().positive());
const balanceTransactionId = z.string().regex(/^txn_[a-z0-9]+$/i);
const payoutExpectation = z.object({
  recipientId: z.string().regex(/^acct_[a-z0-9]+$/i),
  chargeId: z.string().regex(/^ch_[a-z0-9]+$/i),
  chargeBalanceId: balanceTransactionId,
  paymentIntentId: z.string().regex(/^pi_[a-z0-9]+$/i),
  transferId: z.string().regex(/^tr_[a-z0-9]+$/i),
  payoutId: z.string().regex(/^po_[a-z0-9]+$/i),
  bankAccountId: z.string().regex(/^ba_[a-z0-9]+$/i),
  currency: z.literal("USD"),
  grossMinor: minorUnits,
  amountMinor: minorUnits,
});

const stripeMoney = {
  id: z.string(),
  livemode: z.literal(false),
  currency: z.literal("usd"),
  amount: z.int().positive(),
};

const chargeSchema = z.object({
  ...stripeMoney,
  object: z.literal("charge"),
  payment_intent: z.string(),
  balance_transaction: balanceTransactionId,
  paid: z.literal(true),
  captured: z.literal(true),
  status: z.literal("succeeded"),
  amount_captured: z.int().positive(),
  disputed: z.literal(false),
  refunded: z.literal(false),
  amount_refunded: z.literal(0),
});

const transferSchema = z.object({
  ...stripeMoney,
  object: z.literal("transfer"),
  destination: z.string(),
  source_transaction: z.string(),
  destination_payment: z.string().regex(/^py_[a-z0-9]+$/i),
  reversed: z.literal(false),
  amount_reversed: z.literal(0),
});

const payoutSchema = z.object({
  ...stripeMoney,
  object: z.literal("payout"),
  automatic: z.literal(true),
  method: z.literal("standard"),
  type: z.literal("bank_account"),
  destination: z.string(),
  status: z.enum(["pending", "in_transit", "paid", "failed", "canceled"]),
  reconciliation_status: z.enum(["in_progress", "completed", "not_applicable"]),
  arrival_date: z.int().positive().max(253402300799),
  balance_transaction: balanceTransactionId.nullable(),
  failure_balance_transaction: balanceTransactionId.nullish(),
  failure_code: z.string().min(1).nullish(),
  failure_message: z.string().min(1).nullish(),
  original_payout: z.null().optional(),
  reversed_by: z.null().optional(),
});

const balanceTransactionSchema = z.object({
  id: balanceTransactionId,
  object: z.literal("balance_transaction"),
  currency: z.literal("usd"),
  status: z.literal("available"),
  type: z.enum(["payment", "payout"]),
  source: z.string(),
  amount: z.int(),
  net: z.int(),
  fee: z.literal(0),
  exchange_rate: z.null(),
});

const payoutTransactionListSchema = z.object({
  object: z.literal("list"),
  has_more: z.literal(false),
  data: z.array(balanceTransactionSchema).min(1).max(2),
});

function matchesPayoutDebit(
  transaction: z.infer<typeof balanceTransactionSchema>,
  payout: z.infer<typeof payoutSchema>,
): boolean {
  return transaction.id === payout.balance_transaction && transaction.source === payout.id &&
    transaction.type === "payout" && transaction.amount === -payout.amount && transaction.net === -payout.amount;
}

/**
 * Validate authenticated Stripe reads for one USD pilot allocation. The caller
 * must fetch the payout, its filtered membership list, and its debit in the
 * expected connected account context. Stripe only exposes membership for
 * standard automatic payouts.
 */
export function verifyStripeSandboxPayout(
  expected: StripeSandboxPayoutExpectation,
  evidence: StripeSandboxPayoutEvidence,
): StripeSandboxPayout {
  const scope = payoutExpectation.safeParse(expected);
  const charge = chargeSchema.safeParse(evidence.charge);
  const transfer = transferSchema.safeParse(evidence.transfer);
  const payout = payoutSchema.safeParse(evidence.payout);
  const unverified = { status: "unverified" } as const;
  if (!scope.success || !charge.success || !transfer.success || !payout.success) return unverified;

  const { chargeId, chargeBalanceId, paymentIntentId, recipientId, transferId, payoutId, bankAccountId, grossMinor, amountMinor, currency } = scope.data;
  if (amountMinor > grossMinor || charge.data.id !== chargeId || charge.data.payment_intent !== paymentIntentId ||
      charge.data.balance_transaction !== chargeBalanceId ||
      charge.data.amount !== grossMinor || charge.data.amount_captured !== grossMinor ||
      transfer.data.id !== transferId || transfer.data.source_transaction !== chargeId ||
      transfer.data.destination !== recipientId || transfer.data.amount !== amountMinor ||
      payout.data.id !== payoutId || payout.data.destination !== bankAccountId || payout.data.amount !== amountMinor) return unverified;

  const { status } = payout.data;
  if (status === "failed" || status === "canceled") return { status };
  if (payout.data.failure_balance_transaction || payout.data.failure_code || payout.data.failure_message ||
      payout.data.reconciliation_status === "not_applicable") return unverified;

  if (status !== "paid") return { status };
  if (payout.data.reconciliation_status === "in_progress") return { status: "reconciling" };

  const debit = balanceTransactionSchema.safeParse(evidence.payoutDebit);
  const membership = payoutTransactionListSchema.safeParse(evidence.payoutTransactions);
  if (!debit.success || !membership.success || !matchesPayoutDebit(debit.data, payout.data)) return unverified;

  const credits = membership.data.data.filter(transaction => transaction.id !== debit.data.id);
  const [credit] = credits;
  if (credits.length !== 1 || credit.type !== "payment" || credit.source !== transfer.data.destination_payment ||
      credit.amount !== amountMinor || credit.net !== amountMinor ||
      membership.data.data.some(transaction => transaction.id === debit.data.id && !matchesPayoutDebit(transaction, payout.data))) {
    return unverified;
  }

  const arrivalDate = new Date(payout.data.arrival_date * 1000).toISOString().slice(0, 10);
  return { status, amountMinor: String(amountMinor), currency, arrivalDate };
}
