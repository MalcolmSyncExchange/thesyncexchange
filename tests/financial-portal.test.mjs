import { formatStripeInvoiceMinor } from "../lib/finance/stripe-money.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { artistFinancialTotals, artistStatementCsv } from '../lib/finance/portal.mjs';
import { formatMinor } from '../lib/finance/accounting.mjs';
import { loadAuthModule } from './helpers/auth-system-harness.mjs';
import { z } from 'zod';
const a={partyId:'master',legalName:'Artist',attributedToYou:true,owedMinor:'800',heldMinor:'200',pendingMinor:'800',refundAndLossMinor:'200',recoveryMinor:'0',paidMinor:'0',availableMinor:'0'};
const order=(overrides={})=>({orderId:'order1',createdAt:'2026-11-20',trackTitle:'Licensed recording',currency:'USD',paidEvidence:true,managedSale:true,platformFeeMinor:'200',allocations:[a],...overrides});
test('unposted pending or failed allocations never contribute earned revenue',()=>{
 const rows=artistFinancialTotals([order(),order({orderId:'pending',paidEvidence:false}),order({orderId:'failed',paidEvidence:false})]);
 assert.equal(rows[0].earnedMinor,'800'); assert.equal(rows[0].pendingMinor,'1600');assert.equal(rows[0].commissionMinor,'200');assert.equal(rows[0].availableMinor,'0');assert.equal(rows[0].paidMinor,'0');
});
test('partial/full refunds and disputes use recorded reversals, held balances and recovery',()=>{
 const partial=artistFinancialTotals([order({allocations:[{...a,owedMinor:'400',refundAndLossMinor:'600',heldMinor:'400'}]})])[0]; assert.equal(partial.earnedMinor,'400');assert.equal(partial.lossesMinor,'600');assert.equal(partial.heldMinor,'400');
 const full=artistFinancialTotals([order({platformFeeMinor:'0',allocations:[{...a,owedMinor:'0',refundAndLossMinor:'1000',heldMinor:'0',recoveryMinor:'100'}]})])[0]; assert.equal(full.earnedMinor,'0');assert.equal(full.recoveryMinor,'100');assert.equal(full.commissionMinor,'0');
});
test('currencies, exact large totals, ownership and missing values remain separate',()=>{
 const rows=artistFinancialTotals([order({allocations:[{...a,owedMinor:'9007199254740991'}, {...a,attributedToYou:false,owedMinor:'999999'}]}),order({orderId:'large',allocations:[{...a,owedMinor:'9007199254740991'}]}),order({orderId:'yen',currency:'JPY'})]);
 assert.equal(rows[0].earnedMinor,'18014398509481982');assert.equal(rows[1].earnedMinor,'800');assert.equal(formatMinor(rows[1].earnedMinor,'JPY'),'JPY 800');assert.equal(formatMinor('800','KWD'),'KWD 0.800');
 assert.throws(()=>artistFinancialTotals([order(),order()]));assert.throws(()=>artistFinancialTotals([order({allocations:[{...a,owedMinor:'NaN'}]})]));
});
test('statements exclude other contributors and neutralize spreadsheet formulas and canary links',()=>{
 const csv=artistStatementCsv([order({trackTitle:'=HYPERLINK("https://bad.invalid")',allocations:[a,{...a,attributedToYou:false,legalName:'PRIVATE_OTHER_BUYER'}]})]);
 assert.match(csv,/"'=HYPERLINK/);assert.doesNotMatch(csv,/PRIVATE_OTHER_BUYER/);assert.match(csv,/TEST accounting; not a bank statement/); assert.match(csv,/Net earned minor/);
});

const pilotArtist = '11111111-1111-4111-8111-111111111111';
const otherArtist = '22222222-2222-4222-8222-222222222222';
const pilotOrigin = 'https://payout-preview.example.test';
const pilotAccount = 'acct_FixtureRecipient';
const pilotLink = `https://connect.stripe.com/setup/e/${pilotAccount}/test-link-token`;

function payoutPilot({ target = 'preview', origin = pilotOrigin, active = true, authorized = true,
  enabled = 'true', key = 'rk_test_Fixture', platform = 'acct_FixturePlatform', recipient = {},
  status = 'restricted', due = true, bankStatus, link = {} } = {}) {
  const calls = [];
  const config = {
    TSE_PAYOUT_PILOT_ENABLED: enabled,
    TSE_PAYOUT_PILOT_ARTIST_ID: pilotArtist,
    TSE_PAYOUT_PILOT_PLATFORM_ID: 'acct_FixturePlatform',
    TSE_PAYOUT_PILOT_RECIPIENT_ID: pilotAccount,
    TSE_PAYOUT_PILOT_STRIPE_KEY: key,
  };
  const service = loadAuthModule('services/artist/payout-setup.ts', {
    'server-only': {},
    zod: { z },
    '@/lib/env': { env: { demoMode: false, configuredAppUrl: origin }, getDeploymentTarget: () => target },
    '@/services/auth/authorization': {
      async requireAccountScope(role, id) {
        assert.equal(role, 'artist');
        assert.equal(id, pilotArtist);
        if (!authorized) throw new Error('Invalid artist scope');
        return { supabase: {
          rpc(name) {
            assert.equal(name, 'auth_session_is_active');
            return { abortSignal: async () => ({ data: active, error: null }) };
          },
        } };
      },
    },
  }, {
    process: { env: config },
    async fetch(input, options) {
      const url = new URL(input);
      calls.push({ url, method: options.method, body: options.body && Object.fromEntries(options.body) });
      assert.equal(url.origin, 'https://api.stripe.com');
      assert.equal(options.redirect, 'error');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.headers.Authorization, 'Bearer rk_test_Fixture');
      if (url.pathname === '/v1/account') return Response.json({ id: platform, object: 'account' });
      if (url.pathname === `/v2/core/accounts/${pilotAccount}`) {
        return Response.json({
          id: pilotAccount, object: 'v2.core.account', livemode: false, dashboard: 'express',
          applied_configurations: ['recipient'],
          defaults: { responsibilities: { fees_collector: 'application', losses_collector: 'application' } },
          configuration: { recipient: { capabilities: { stripe_balance: {
            stripe_transfers: { status },
            ...(bankStatus ? { payouts: { status: bankStatus } } : {}),
          } } } },
          requirements: { entries: due ? [{ minimum_deadline: { status: 'currently_due' } }] : [] },
          ...recipient,
        });
      }
      assert.equal(url.pathname, '/v1/account_links');
      assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
      return Response.json({
        object: 'account_link', expires_at: Math.floor(Date.now() / 1000) + 60, url: pilotLink, ...link,
      });
    },
  });
  return { ...service, calls };
}

test('payout setup fails closed before Stripe for non-preview, wrong or inactive artist, live key and bad origin', async () => {
  for (const [settings, actor] of [
    [{ target: 'production' }, pilotArtist],
    [{ target: 'local' }, pilotArtist],
    [{}, otherArtist],
    [{ authorized: false }, pilotArtist],
    [{ active: false }, pilotArtist],
    [{ enabled: 'false' }, pilotArtist],
    [{ key: 'sk_live_Fixture' }, pilotArtist],
    [{ origin: 'https://thesyncexchange.com' }, pilotArtist],
    [{ origin: `${pilotOrigin}/unexpected` }, pilotArtist],
  ]) {
    const service = payoutPilot(settings);
    assert.notEqual((await service.getPayoutSetup(actor)).status, 'action_required');
    assert.equal(await service.createPayoutSetupLink(actor), null);
    assert.equal(service.calls.length, 0);
  }
});

test('only the pinned sandbox recipient can receive a hosted link with fixed callbacks', async () => {
  const service = payoutPilot();
  assert.equal((await service.getPayoutSetup(pilotArtist)).status, 'action_required');
  assert.equal(await service.createPayoutSetupLink(pilotArtist), pilotLink);
  const [post] = service.calls.filter(call => call.method === 'POST');
  assert.deepEqual(post.body, {
    account: pilotAccount,
    type: 'account_onboarding',
    return_url: `${pilotOrigin}/artist/payout-settings?setup=returned`,
    refresh_url: `${pilotOrigin}/artist/payout-settings?setup=expired`,
  });
  for (const settings of [
    { platform: 'acct_OtherPlatform' },
    { recipient: { livemode: true } },
    { recipient: { id: 'acct_WrongRecipient' } },
    { recipient: { applied_configurations: ['recipient', 'merchant'] } },
  ]) {
    const rejected = payoutPilot(settings);
    assert.equal((await rejected.getPayoutSetup(pilotArtist)).status, 'status_unavailable');
    assert.equal(await rejected.createPayoutSetupLink(pilotArtist), null);
    assert.ok(rejected.calls.every(call => call.method === 'GET'));
  }
});

test('provider transfer state and requirements determine status, and unsafe or stale links are rejected', async () => {
  for (const [status, due, expected] of [
    ['active', false, 'setup_complete'],
    ['active', true, 'action_required'],
    ['pending', false, 'in_review'],
    ['rejected', true, 'restricted'],
  ]) {
    const service = payoutPilot({ status, due });
    const setup = await service.getPayoutSetup(pilotArtist);
    assert.equal(setup.status, expected);
    assert.equal(setup.sandboxBankReady, false);
    if (expected !== 'action_required') {
      assert.equal(await service.createPayoutSetupLink(pilotArtist), null);
      assert.ok(service.calls.every(call => call.method === 'GET'));
    }
  }
  const bankReady = await payoutPilot({ status: 'active', due: false, bankStatus: 'active' }).getPayoutSetup(pilotArtist);
  assert.equal(bankReady.status, 'setup_complete');
  assert.equal(bankReady.sandboxBankReady, true);
  for (const link of [
    { url: pilotLink.replace('connect.stripe.com', 'connect.stripe.com.evil.test') },
    { url: pilotLink.replace(pilotAccount, 'acct_Other') },
    { url: pilotLink.replace('/setup/e/', '/setup/c/') },
    { url: `${pilotLink}?unexpected=true` },
    { object: 'v2.core.account_link' },
    { expires_at: 946684800 },
  ]) {
    assert.equal(await payoutPilot({ link }).createPayoutSetupLink(pilotArtist), null);
  }
});

test('sandbox payout trace acquires privileged evidence only for the active pilot Artist and uses account-scoped reads', async () => {
  const orderId = '33333333-3333-4333-8333-333333333333';
  const platformId = 'acct_FixturePlatform';
  const config = {
    TSE_PAYOUT_PROOF_ENABLED: 'true', TSE_PAYOUT_PILOT_ARTIST_ID: pilotArtist,
    TSE_PAYOUT_PROOF_ORDER_ID: orderId, TSE_PAYOUT_PROOF_PARTY_ID: 'master',
    TSE_PAYOUT_PROOF_TRANSFER_ID: 'tr_Fixture', TSE_PAYOUT_PROOF_PAYOUT_ID: 'po_Fixture',
    TSE_PAYOUT_PROOF_BANK_ACCOUNT_ID: 'ba_Fixture', TSE_PAYOUT_PROOF_STRIPE_KEY: 'rk_test_Fixture',
  };
  const source = { orderId, platformId, chargeId: 'ch_Fixture', chargeBalanceId: 'txn_Charge', paymentIntentId: 'pi_Fixture', currency: 'USD', grossMinor: '5000', amountMinor: '2400' };
  function load({ enabled = 'true', gated = true, active = true, actor = pilotArtist, data = source } = {}) {
    const calls = [];
    const { getSandboxPayoutTrace } = loadAuthModule('services/finance/sandbox-payout-trace.ts', {
      'server-only': {}, zod: { z },
      '@/services/artist/payout-setup': { getPayoutPilotScope: () => gated ? { platformId, recipientId: pilotAccount } : null },
      '@/services/auth/authorization': { async requireAccountScope(role, expected) {
        assert.equal(role, 'artist');
        if (actor !== expected) throw new Error('Wrong Artist');
        return { user: { id: actor }, supabase: { rpc() { return { abortSignal: async () => ({ data: active }) }; } } };
      } },
      '@/services/supabase/admin': { createAdminSupabaseClient() {
        calls.push('source');
        return { rpc(name, args) {
          assert.equal(name, 'read_sandbox_artist_payout_source');
          assert.equal(args.p_artist, pilotArtist);
          assert.equal(args.p_order, orderId);
          assert.equal(args.p_party, 'master');
          return { abortSignal: async () => ({ data }) };
        } };
      } },
      '@/lib/finance/stripe-sandbox-payout-proof': { verifyStripeSandboxPayout(expected, evidence) {
        assert.equal(expected.amountMinor, '2400');
        assert.equal(expected.recipientId, pilotAccount);
        assert.equal(expected.chargeBalanceId, 'txn_Charge');
        assert.equal(expected.bankAccountId, 'ba_Fixture');
        assert.equal(evidence.payoutDebit.internal, true);
        return { status: 'paid', amountMinor: '2400', currency: 'USD' };
      } },
    }, { process: { env: { ...config, TSE_PAYOUT_PROOF_ENABLED: enabled } }, async fetch(url, options) {
      const path = new URL(url);
      assert.equal(path.origin, 'https://api.stripe.com');
      assert.equal(options.redirect, 'error');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, 'Bearer rk_test_Fixture');
      const connected = path.pathname.startsWith('/v1/payouts/') || path.pathname.startsWith('/v1/balance_transactions');
      assert.equal(options.headers['Stripe-Account'], connected ? pilotAccount : undefined);
      calls.push(path.pathname + path.search);
      if (path.pathname === '/v1/account') return Response.json({ object: 'account', id: platformId });
      if (path.pathname === '/v1/payouts/po_Fixture') return Response.json({ status: 'paid', reconciliation_status: 'completed', balance_transaction: 'txn_Fixture' });
      return Response.json({ internal: true });
    } });
    return { getSandboxPayoutTrace, calls };
  }

  for (const settings of [{ enabled: 'false' }, { gated: false }, { active: false }, { actor: otherArtist }]) {
    const trace = load(settings);
    assert.equal(await trace.getSandboxPayoutTrace(), null);
    assert.equal(trace.calls.length, 0);
  }
  const wrongSource = load({ data: { ...source, platformId: 'acct_Other' } });
  assert.equal(await wrongSource.getSandboxPayoutTrace(), null);
  assert.deepEqual(wrongSource.calls, ['source']);
  const valid = load();
  assert.equal(JSON.stringify(await valid.getSandboxPayoutTrace()), JSON.stringify({ orderId, status: 'paid', amountMinor: '2400', currency: 'USD' }));
  assert.equal(valid.calls.length, 7);
  assert.ok(valid.calls.includes('/v1/balance_transactions?payout=po_Fixture&limit=3'));
  assert.ok(valid.calls.includes('/v1/balance_transactions/txn_Fixture'));
});

test('payout setup action rechecks the artist and consumes no client-supplied account or return URL', async () => {
  const verified = [];
  const seen = [];
  const modules = {
    'next/navigation': { redirect: url => { seen.push(url); } },
    '@/services/auth/session': { requireSession: async role => {
      assert.equal(role, 'artist');
      return { id: pilotArtist };
    } },
    '@/services/artist/payout-setup': {
      payoutSettingsPath: '/artist/payout-settings',
      createPayoutSetupLink: async id => { verified.push(id); return pilotLink; },
    },
  };
  const run = loadAuthModule('app/(app)/artist/payout-settings/actions.ts', modules).startPayoutSetup;
  await run({ artistId: otherArtist, returnUrl: 'https://untrusted.invalid' });
  assert.deepEqual(verified, [pilotArtist]);
  assert.deepEqual(seen, [pilotLink]);
  modules['@/services/auth/session'].requireSession = async () => { throw Error('Unavailable'); };
  await assert.rejects(run());
  assert.deepEqual(verified, [pilotArtist]);
});
test('actual overview uses one consistent snapshot and refuses truncated or duplicate records',async()=>{
 const run=report=>loadAuthModule('services/finance/artist-overview.ts',{'server-only':{},'@/lib/finance/portal.mjs':{artistFinancialTotals},'@/services/finance/reports':{getAccountingReport:async(role,page,size)=>{assert.equal(role,'artist');assert.equal(page,1);assert.equal(size,50);return report;}}}).getArtistFinancialOverview();
 assert.equal((await run({total:2,orders:[order(),order({orderId:'second'})]})).totals[0].earnedMinor,'1600');
 assert.equal((await run({total:51,orders:[]})).state,'limited');await assert.rejects(run({total:2,orders:[order()]}));await assert.rejects(run({total:2,orders:[order(),order()]}));
});
test('actual statement route requires authorized report, rejects arbitrary account input and redacts failures',async()=>{
 let calls=0;const modules={'@/services/finance/reports':{getAccountingReport:async(role,page)=>{calls++;assert.equal(role,'artist');assert.equal(page,2);return{orders:[order()]};}},'@/lib/finance/portal.mjs':{artistStatementCsv},'next/navigation':{unstable_rethrow:e=>{if(e.framework)throw e;}}};
 const get=loadAuthModule('app/api/artist/financial-statement/route.ts',modules).GET;
 const r=await get(new Request('https://app.invalid/api/artist/financial-statement?page=2'));assert.equal(r.status,200);assert.match(r.headers.get('Cache-Control'),/private, no-store/);assert.match(r.headers.get('Content-Disposition'),/page-2/);
 assert.equal((await get(new Request('https://app.invalid/api/artist/financial-statement?userId=other'))).status,400);assert.equal(calls,1);
 modules['@/services/finance/reports'].getAccountingReport=async()=>{throw Error('SECRET stack database signed-url email@canary.invalid');};
 const denied=await get(new Request('https://app.invalid/api/artist/financial-statement?page=2'));assert.equal(denied.status,503);assert.doesNotMatch(await denied.text(),/SECRET|signed-url|canary/);
});
test('actual report service checks role before RPC and never converts permission errors to empty reports',async()=>{
 const calls=[];const load=(deny=false)=>loadAuthModule('services/finance/reports.ts',{'server-only':{},'@/services/auth/session':{requireSession:async role=>{calls.push(role);if(deny)throw Error('denied');}},'@/services/supabase/server':{createServerSupabaseClient:async()=>({rpc:async()=>{calls.push('rpc');return{data:null,error:{code:'42501',message:'PRIVATE'}};}})}}).getAccountingReport;
 await assert.rejects(load(true)('artist'));assert.deepEqual(calls,['artist']);calls.length=0;await assert.rejects(load()('admin'),/Accounting evidence is unavailable/);assert.deepEqual(calls,['admin','rpc']);
});
test('subscription screen has no activation or misleading verified-subscription state',()=>{
 const source=readFileSync(new URL('../components/finance/subscription-status.tsx',import.meta.url),'utf8');assert.match(source,/USD 19.99/);assert.match(source,/USD 49.99/);assert.match(source,/Recurring billing is unavailable/);assert.doesNotMatch(source,/<form|<button|checkout\.sessions|subscriptions\.create/);
});

test('Stripe invoice currency exceptions do not inherit the wrong ISO exponent',()=>{for(const [currency,amount,expected] of [['JPY',1200,'JPY 1,200'],['USD',1200,'USD 12.00'],['KWD',1200,'KWD 1.200'],['ISK',500,'ISK 5'],['UGX',500,'UGX 5']]) assert.equal(formatStripeInvoiceMinor(amount,currency),expected);for(const currency of ['ISK','UGX'])assert.throws(()=>formatStripeInvoiceMinor(501,currency));});
