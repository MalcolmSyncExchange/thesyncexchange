import assert from "node:assert/strict";
import test from "node:test";

import {
  type StripeSandboxPayoutEvidence,
  type StripeSandboxPayoutExpectation,
  verifyStripeSandboxPayout,
} from "../lib/finance/stripe-sandbox-payout-proof.ts";

const expected: StripeSandboxPayoutExpectation = {
  recipientId: "acct_Artist",
  chargeId: "ch_Charge",
  chargeBalanceId: "txn_ChargeBalance",
  paymentIntentId: "pi_Intent",
  transferId: "tr_Transfer",
  payoutId: "po_Payout",
  bankAccountId: "ba_Bank",
  currency: "USD",
  grossMinor: "5000",
  amountMinor: "2400",
};

const charge = {
  object: "charge",
  id: expected.chargeId,
  balance_transaction: expected.chargeBalanceId,
  payment_intent: expected.paymentIntentId,
  currency: "usd",
  livemode: false,
  paid: true,
  captured: true,
  status: "succeeded",
  amount: 5000,
  amount_captured: 5000,
  disputed: false,
  refunded: false,
  amount_refunded: 0,
};

const transfer = {
  object: "transfer",
  id: expected.transferId,
  livemode: false,
  currency: "usd",
  amount: 2400,
  source_transaction: expected.chargeId,
  destination: expected.recipientId,
  destination_payment: "py_ArtistFunds",
  reversed: false,
  amount_reversed: 0,
};

const payout = {
  object: "payout",
  id: expected.payoutId,
  livemode: false,
  currency: "usd",
  amount: 2400,
  automatic: true,
  method: "standard",
  type: "bank_account",
  destination: expected.bankAccountId,
  status: "paid",
  reconciliation_status: "completed",
  balance_transaction: "txn_BankDebit",
  arrival_date: Date.UTC(2026, 10, 30) / 1000,
  failure_balance_transaction: null,
  failure_code: null,
  failure_message: null,
  original_payout: null,
  reversed_by: null,
};

const credit = {
  object: "balance_transaction",
  id: "txn_ArtistCredit",
  type: "payment",
  source: transfer.destination_payment,
  currency: "usd",
  status: "available",
  amount: 2400,
  net: 2400,
  fee: 0,
  exchange_rate: null,
};

const payoutDebit = {
  ...credit,
  id: payout.balance_transaction,
  type: "payout",
  source: payout.id,
  amount: -2400,
  net: -2400,
};

const payoutTransactions = { object: "list", has_more: false, data: [credit] };
const proof = { charge, transfer, payout, payoutDebit, payoutTransactions };

function rejectEvidence(changes: Partial<StripeSandboxPayoutEvidence>) {
  assert.deepEqual(verifyStripeSandboxPayout(expected, { ...proof, ...changes }), { status: "unverified" });
}

test("verifies a single allocation in a paid automatic payout and returns only display fields", () => {
  const display = { status: "paid", amountMinor: "2400", currency: "USD", arrivalDate: "2026-11-30" };
  assert.deepEqual(verifyStripeSandboxPayout(expected, proof), display);
  assert.deepEqual(verifyStripeSandboxPayout(expected, {
    ...proof,
    payoutTransactions: { ...payoutTransactions, data: [credit, payoutDebit] },
  }), display);
});

test("requires both matching settled membership and the independently retrieved bank debit", () => {
  rejectEvidence({ payoutTransactions: undefined });
  rejectEvidence({ payoutDebit: undefined });
  rejectEvidence({ payoutTransactions: { ...payoutTransactions, has_more: true } });
  rejectEvidence({ payoutTransactions: { ...payoutTransactions, data: [] } });
  rejectEvidence({ payoutTransactions: { ...payoutTransactions, data: [credit, { ...payoutDebit, net: -2 }] } });
  for (const changes of [{ amount: 2400 }, { net: -2399 }, { source: "po_Another" }, { id: "txn_Another" }]) {
    rejectEvidence({ payoutDebit: { ...payoutDebit, ...changes } });
  }
});

test("rejects unrelated, duplicate, wrong-currency, and amount-adjusted payout members", () => {
  for (const entry of [
    { ...credit, source: "py_Another" },
    { ...credit, currency: "cad" },
    { ...credit, amount: 2401, fee: 1 },
    { ...credit, exchange_rate: 1 },
    { ...credit, status: "pending" },
  ]) {
    rejectEvidence({ payoutTransactions: { ...payoutTransactions, data: [entry] } });
  }
  rejectEvidence({ payoutTransactions: { ...payoutTransactions, data: [credit, credit] } });
  rejectEvidence({ payoutTransactions: {
    ...payoutTransactions,
    data: [credit, { ...credit, id: "txn_Another", source: "py_Another" }],
  } });
});

test("rejects any break in the captured sandbox charge and the exact recipient transfer", () => {
  for (const change of [
    { livemode: true }, { captured: false }, { paid: false }, { status: "failed" }, { disputed: true },
    { refunded: true }, { amount_refunded: 1 }, { amount_captured: 4999 }, { currency: "cad" },
    { payment_intent: "pi_Another" }, { id: "ch_Another" }, { balance_transaction: null },
    { balance_transaction: "txn_UnrelatedCharge" },
  ]) {
    rejectEvidence({ charge: { ...charge, ...change } });
  }
  for (const change of [
    { livemode: true }, { destination: "acct_Another" }, { id: "tr_Another" },
    { amount: 2399 }, { source_transaction: null }, { source_transaction: "ch_Another" },
    { amount_reversed: 1 }, { reversed: true }, { destination_payment: null },
  ]) {
    rejectEvidence({ transfer: { ...transfer, ...change } });
  }
});

test("rejects manual, instant, wrong-bank, live, reversed, or contradictory paid payouts", () => {
  for (const change of [
    { automatic: false }, { method: "instant" }, { id: "po_Another" }, { livemode: true },
    { destination: "ba_Another" }, { reconciliation_status: "not_applicable" },
    { reversed_by: "po_Reverse" }, { original_payout: "po_Original" },
    { failure_balance_transaction: "txn_Failed" }, { failure_code: "account_closed" },
    { failure_message: "Closed bank account" }, { amount: 2401 }, { arrival_date: Infinity },
  ]) {
    rejectEvidence({ payout: { ...payout, ...change } });
  }
});

test("reports only the status when paid payout membership is unavailable", () => {
  const { charge, transfer } = proof;
  for (const status of ["pending", "in_transit", "paid"] as const) {
    assert.deepEqual(verifyStripeSandboxPayout(expected, {
      charge, transfer,
      payout: { ...payout, status, reconciliation_status: "in_progress", balance_transaction: null },
    }), { status: status === "paid" ? "reconciling" : status });
  }
  for (const status of ["failed", "canceled"] as const) {
    assert.deepEqual(verifyStripeSandboxPayout(expected, {
      charge, transfer,
      payout: { ...payout, status, failure_balance_transaction: "txn_Failed", failure_code: "account_closed" },
    }), { status });
  }
});

test("rejects unrepresentable pilot amounts and mismatched local currencies", () => {
  for (const change of [
    { currency: "CAD" }, { amountMinor: "02400" }, { amountMinor: "2.4e3" },
    { grossMinor: "9007199254740993" }, { grossMinor: "2399" }, { chargeBalanceId: "ch_Charge" },
  ]) {
    assert.deepEqual(verifyStripeSandboxPayout({ ...expected, ...change }, proof), { status: "unverified" });
  }
});
