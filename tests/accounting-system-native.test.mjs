import test from 'node:test';import assert from 'node:assert/strict';import pg from 'pg';
import {fixture as provider,mediaTestSocket,mediaTestPort} from './helpers/submission-media-postgres.mjs';
import {setup,ids,randomUUID,call,bind,freeze,prepare,act,balance,report,artist,admin,balanced} from './helpers/accounting-fixture.mjs';
import {providerFixture,endpoint,credential,signing} from './helpers/financial-provider-fixture.mjs';
import {normalizeProviderEvent} from '../lib/finance/provider-events.mjs';import {readProviderEvidence} from '../services/finance/provider-reader.mjs';
const fixture=async(fn,{providerBook=false}={})=>{const base=await provider(),config={host:mediaTestSocket,port:mediaTestPort,user:'slice3_fixture_admin',database:base.name},client=new pg.Client(config);await client.connect();const db={query:(s,p)=>client.query(s,p),exec:s=>client.query(s),name:base.name};try{await db.exec("set request.jwt.claim.role='service_role';insert into storage.buckets(id,name,public) values('rights-evidence','rights-evidence',false)");const c=providerBook?null:await setup(db);await fn(db,c,config);}finally{await client.end();await base.close();}};
async function sessions(config){const all=[new pg.Client(config),new pg.Client(config)];for(const c of all){await c.connect();const session=randomUUID();await c.query('insert into auth.sessions(id,user_id) values($1,$2)',[session,ids.admin]);await c.query('set role authenticated');await c.query("select set_config('request.jwt.claim.role','authenticated',false),set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.session_id',$2,false),set_config('request.jwt.claim.aal','aal2',false)",[ids.admin,session]);}return all;}
async function pair(config,fn){const clients=await sessions(config);try{return await fn(clients);}finally{await Promise.all(clients.map(c=>c.end()));}}
test('native accounting: concurrent identical payee binding and payout actions serialize to one retained effect',()=>fixture(async(db,c,config)=>{
 await pair(config,async clients=>{const key=randomUUID(),args=[c.order,'master',ids.a,null,key,'SYNTHETIC reviewed identity','SYNTHETIC native evidence'];const b=await Promise.all(clients.map(x=>x.query('select accounting_bind_payee($1,$2,$3,$4,$5,$6,$7) value',args)));assert.equal(b[0].rows[0].value,b[1].rows[0].value);});
 await freeze(db,c);const p=await prepare(db,c);await pair(config,async clients=>{const key=randomUUID(),args=[p,1,'schedule',key,'SYNTHETIC native schedule','SYNTHETIC reservation'];const out=await Promise.all(clients.map(x=>x.query('select accounting_act_payout($1,$2,$3,$4,$5,$6) value',args)));assert.deepEqual(out[0].rows,out[1].rows);});assert.equal(await balance(db,c,'reserved:master'),-2400n);assert.equal((await db.query('select count(*)::int n from finance_private.payout_events')).rows[0].n,2);assert.ok(await balanced(db));
}));
test('native accounting: competing independent payout preparations cannot reserve the same earnings twice',()=>fixture(async(db,c,config)=>{
 await bind(db,c);await freeze(db,c);const idsP=[await prepare(db,c,{amount:1600}),await prepare(db,c,{amount:1600})];await pair(config,async clients=>{const out=await Promise.allSettled(clients.map((x,i)=>x.query('select accounting_act_payout($1,1,\'schedule\',$2,\'SYNTHETIC competition\',\'SYNTHETIC approval\') value',[idsP[i],randomUUID()])));assert.equal(out.filter(x=>x.status==='fulfilled').length,1);});assert.equal(await balance(db,c,'reserved:master'),-1600n);assert.equal(await balance(db,c,'payable:master'),-800n);assert.ok(await balanced(db));
}));
test('native accounting: concurrent completion and refund preserve balances and prevent stale settlement after refund commits',()=>fixture(async(db,c,config)=>{
 await bind(db,c);await freeze(db,c);const p=await prepare(db,c);await act(db,p,1,'schedule');await pair(config,async clients=>{
 await clients[0].query('reset role');await clients[0].query("set request.jwt.claim.role='service_role'");await clients[0].query('begin');await clients[0].query('select id from orders where id=$1 for update',[c.order]);
 const attempt=clients[1].query("select accounting_act_payout($1,2,'simulate_complete',$2,'SYNTHETIC race','SYNTHETIC evidence') value",[p,randomUUID()]);const caught=attempt.then(()=>false,()=>true);
 await clients[0].query('reset role');await clients[0].query("set request.jwt.claim.role='service_role'");await clients[0].query("select record_purchase_completion_event($1,'acct_fixture','evt_nativeAccountingRefund','cs_test_fixture','pi_fixture','charge.refunded','REFUNDED',5000,5000,'USD',$2,clock_timestamp())",[c.order,'b'.repeat(64)]);await clients[0].query('select post_financial_order($1)',[c.order]);await clients[0].query('commit');assert.equal(await caught,true);
 });await act(db,p,2,'hold');assert.equal(await balance(db,c,'payable:master'),0n);assert.equal(await balance(db,c,'reserved:master'),0n);assert.ok(await balanced(db));
}));
test('native accounting: completion interruption rolls back journals and history; replay and reversal reconcile with real SHA256',()=>fixture(async(db,c)=>{
 await bind(db,c);await freeze(db,c);const p=await prepare(db,c);await act(db,p,1,'schedule');const key=randomUUID();await db.exec('begin');await act(db,p,2,'simulate_complete',key);await db.exec('rollback');assert.equal(await balance(db,c,'payout_clearing'),0n);await act(db,p,2,'simulate_complete',key);await act(db,p,3,'reverse');const evidence=(await report(db)).orders[0].accounting;assert.ok(!evidence.issues.some(x=>x.includes('allocation_mismatch')));assert.ok(await balanced(db));assert.equal((await db.query("select length(purchase_hash) n from finance_private.books")).rows[0].n,64);assert.equal((await db.query("select rolsuper from pg_roles where rolname='postgres'")).rows[0].rolsuper,false);
}));
test('native accounting: signed duplicate capture, exclusive worker lease and duplicate concurrent completion post exactly once',()=>fixture(async(db,_c,config)=>{
 const f=await providerFixture(db),ev=f.event(),raw=JSON.stringify(ev);f.state.events.set(ev.id,structuredClone(ev));const services=[new pg.Client(config),new pg.Client(config)];try{for(const s of services){await s.connect();await s.query("set role service_role;set request.jwt.claim.role='service_role'");}
 const capture=await Promise.all(services.map(s=>s.query('select ingest_financial_provider_event($1,$2,$3,$4,$5) value',[endpoint,credential,signing,raw,normalizeProviderEvent(ev)])));assert.ok(capture.every(x=>x.rows[0].value));
 const claims=await Promise.all(services.map(s=>s.query('select claim_financial_provider_job($1,$2) value',[endpoint,credential])));const jobs=claims.map(x=>x.rows[0].value).filter(Boolean);assert.equal(jobs.length,1);const job=jobs[0],proof=await readProviderEvidence(job,f.stripe);
 const out=await Promise.all(services.map(s=>s.query('select finish_financial_provider_job($1,$2,$3,$4) value',[endpoint,job.id,job.token,proof])));assert.ok(out.some(x=>x.rows[0].value.state==='posted'));assert.equal((await db.query("select count(*)::int n from finance_private.journals where economic_key='purchase'")).rows[0].n,1);assert.equal((await db.query('select count(*)::int n from finance_private.provider_effects')).rows[0].n,1);assert.ok(await balanced(db));
 }finally{await Promise.all(services.map(s=>s.end()));}
},{providerBook:true}));
test('native accounting: the sandbox payout source joins the signed Checkout receipt to one posted Artist share',()=>fixture(async(db)=>{
 const f=await providerFixture(db,{matchingPaidReceipt:true});
 await f.capture(f.event());
 assert.equal((await f.run()).posted,1);
 await bind(db,f.c);
 const args=[ids.a,f.c.order,'master'];
 const sql='select public.read_sandbox_artist_payout_source($1,$2,$3) as source';
 const {rows:[row]}=await db.query(sql,args);
 assert.deepEqual(row.source,{orderId:f.c.order,platformId:'acct_fixture',chargeId:'ch_fixture',chargeBalanceId:'txn_charge',paymentIntentId:'pi_fixture',currency:'USD',grossMinor:'5000',amountMinor:'2400'});
 await db.exec('set role authenticated');
 try {await assert.rejects(db.query(sql,args),{code:'42501'});}
 finally {await db.exec('reset role');}
},{providerBook:true}));
test('native accounting: current Auth expiry and MFA isolation deny read and financial mutation without private grants',()=>fixture(async(db,c)=>{
 await db.exec('alter table auth.sessions add column not_after timestamptz');await bind(db,c);const expired=randomUUID();await db.query("insert into auth.sessions(id,user_id,not_after) values($1,$2,clock_timestamp()-interval '1 second')",[expired,ids.a]);const {asActor}=await import('./helpers/artist-baseline-db.mjs');await asActor(db,ids.a,()=>assert.rejects(call(db,'accounting_artist_earnings',[1,20]),/Artist/),'authenticated',expired);
 const actual=await artist(db);assert.equal(actual.orders[0].grossMinor,'5000');await asActor(db,ids.admin,()=>assert.rejects(call(db,'accounting_admin_report',[1,20]),/MFA/),'authenticated',undefined,'aal1');for(const table of ['payee_bindings','payout_requests','payout_events','policy_actions']){const r=await db.query("select has_table_privilege('authenticated',$1,'SELECT') permitted",['finance_private.'+table]);assert.equal(r.rows[0].permitted,false);}
}));
