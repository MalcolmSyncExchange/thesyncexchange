import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
export const root = new URL('../../', import.meta.url);
export const source = path => readFileSync(new URL(path, root), 'utf8');
export const snapshot = name => JSON.parse(source(`tests/fixtures/artist-baseline/${name}.json`));
export const ids = { a:'11111111-1111-4111-8111-111111111111', b:'22222222-2222-4222-8222-222222222222', buyer:'33333333-3333-4333-8333-333333333333', admin:'44444444-4444-4444-8444-444444444444', draft:'55555555-5555-4555-8555-555555555555', live:'66666666-6666-4666-8666-666666666666', otherTrack:'77777777-7777-4777-8777-777777777777', order:'88888888-8888-4888-8888-888888888888', license:'99999999-9999-4999-8999-999999999999' };
export const quote = x => `'${String(x).replaceAll("'","''")}'`;
export const ident = x => `"${String(x).replaceAll('"','""')}"`;
// Lightweight policy/row tests only. Platform ownership compatibility must also
// pass managed-storage-baseline.test.mjs using real Supabase supautils.
export const fixtureBootstrapSql = `create role anon; create role authenticated; create role service_role bypassrls; create role supabase_storage_admin;
   create schema auth; create schema storage;
   create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
   create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id) on delete cascade);
   create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
   create function auth.role() returns text language sql stable as $$ select current_setting('request.jwt.claim.role',true) $$;
   create function auth.jwt() returns jsonb language sql stable as $$
     select jsonb_build_object('session_id',nullif(current_setting('request.jwt.claim.session_id',true),''),'aal',nullif(current_setting('request.jwt.claim.aal',true),''),'amr',coalesce(nullif(current_setting('request.jwt.claim.amr',true),'')::jsonb,'[]'::jsonb))
   $$;
   create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
   create table storage.buckets(id text primary key,name text not null,public boolean default false,file_size_limit bigint,allowed_mime_types text[]);
   create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,version text,owner uuid,owner_id text,unique(bucket_id,name));
   alter table storage.objects enable row level security;
   alter table storage.buckets enable row level security;
   grant usage on schema public,auth,storage to anon,authenticated,service_role;
   alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
   grant all on all tables in schema storage to anon,authenticated,service_role;
   select set_config('request.jwt.claim.role','service_role',false);`;
// Vanilla PostgreSQL test containers start without Supabase's preinstalled
// extension. Install it directly in the hosted schema before replaying SQL;
// never relocate it or create a public compatibility function.
export const postgresPgcryptoBootstrapSql = `create schema extensions;
   create extension pgcrypto with schema extensions;`;
export const nativeCryptoBootstrapSql = postgresPgcryptoBootstrapSql;
// PGlite cannot load pgcrypto. This explicit SHA-256-only test adapter uses
// PostgreSQL's real core hash and the hosted signature/schema. Migration calls
// are never rewritten. Real extension/runtime proof lives in gate-d-concurrency.
export const pgliteDigestFixtureSql = `create schema extensions;
   create function extensions.digest(value text,algorithm text) returns bytea language plpgsql immutable strict as $$
   begin
     if algorithm <> 'sha256' then raise exception 'Unsupported fixture digest algorithm'; end if;
     return pg_catalog.sha256(pg_catalog.convert_to(value,'UTF8'));
   end
   $$;`;
export const adaptMigrationForPGlite = sql => sql
  .replace(/create extension if not exists "pgcrypto";/gi,'')
  // Only PGlite lacks extension metadata; native replay uses exact source SQL.
  .replace(/  if pg_catalog\.to_regprocedure\('extensions\.digest\(text,text\)'\)[\s\S]*?end if;/,'');
const novemberCeiling = "20261119004313_digitalocean_november_20usd_ceiling.sql";
const approvedAllowance = "20261119213500_digitalocean_35usd_allowance.sql";

// Fixture replay reconstructs the dormant November control row required by
// the historical allowance. Admission tests still use the real UTC month.
export async function replayAllowanceFixture(file, apply, sql, throughMigration = null) {
 const includesAllowance = throughMigration === null || throughMigration >= approvedAllowance;
 if(includesAllowance && file===novemberCeiling) {
  await apply("update submission_media.do_control set month='2026-11' where singleton");
 }
 await apply(sql);
 if(file===approvedAllowance) {
  await apply("update submission_media.do_control set month=to_char(clock_timestamp() at time zone 'UTC','YYYY-MM') where singleton");
 }
}

// No URL option exists: fixtures always run inside a new in-memory PostgreSQL instance.
export async function database(target='repository', {seed=true,throughMigration=null}={}) {
 if (!['repository','pr27','historical-repository','production','staging'].includes(target)) throw Error('Unknown captured baseline');
 const availableMigrations=readdirSync(new URL('supabase/migrations/',root)).filter(x=>x.endsWith('.sql'));
 if(throughMigration!==null&&!availableMigrations.includes(throughMigration))throw Error('Unknown migration cutoff');
 const db=new PGlite();let rightsRestored=false;
 async function restoreRetainedRights(){if(rightsRestored)return;const targetSchema=JSON.parse(source('docs/audio-reconstruction/production-schema-evidence.json'));await db.exec('create role media_broker_production_login nologin');await db.exec(targetSchema.functions.find(f=>f.schema==='submission_media'&&f.name==='vm_audit_immutable').definition);for(const name of ['20261029023407_artist_master_ownership_rows.sql','20261029032813_artist_structured_rights_and_agreements.sql'])await db.exec(source('tests/fixtures/production-rights/'+name));rightsRestored=true;}
 try {
  await db.exec(`${fixtureBootstrapSql}\n${pgliteDigestFixtureSql}`);
  for(const file of availableMigrations.filter(x=>(throughMigration===null||x<=throughMigration) &&
   (target==='repository' || (target==='pr27' && x<'20261002045900_purchase_completion_foundation.sql') || /^00/.test(x))).sort()) {
   if(target==='repository'&&file==='20261120185517_guided_rights_submission_confirmation.sql')await restoreRetainedRights();
   // Only extension installation is omitted; function names/bodies are unchanged.
   const sql=adaptMigrationForPGlite(source(`supabase/migrations/${file}`));
   try { await replayAllowanceFixture(file, sql => db.exec(sql), sql, throughMigration); } catch(error) { throw Error(`Repository migration ${file}: ${error.message}`,{cause:error}); }
  }
  if(target==='repository') {
   // Restore the already-installed production rights contract only in the local
   // database fixture. These historical DDL files are not pending migrations.
   await restoreRetainedRights();
   if(throughMigration===null||throughMigration>='20261119193818_submission_workflow_repair.sql')await db.exec(source('supabase/migrations/20261119193818_submission_workflow_repair.sql'));
   if(throughMigration===null||throughMigration>='20261119222415_upload_first_optional_tempo.sql')await db.exec(source('supabase/migrations/20261119222415_upload_first_optional_tempo.sql'));
   if(throughMigration===null||throughMigration>='20261120055242_automatic_public_preview_submission.sql')await db.exec(source('supabase/migrations/20261120055242_automatic_public_preview_submission.sql'));
   if(throughMigration===null||throughMigration>='20261120185517_guided_rights_submission_confirmation.sql')await db.exec(source('supabase/migrations/20261120185517_guided_rights_submission_confirmation.sql'));
  }
  if(['production','staging'].includes(target)) await applyCapturedAuthorization(db,snapshot(target));
  if(seed) await seedDatabase(db);
  return db;
 } catch(error) { await db.close(); throw error; }
}
export async function applyCapturedAuthorization(db,s) {
 // Live policy/function/grant replay on repository domain tables; structural drift is compared separately.
 for(const p of (await db.query("select * from pg_policies where schemaname in ('public','storage')")).rows)
  await db.exec(`drop policy ${ident(p.policyname)} on ${ident(p.schemaname)}.${ident(p.tablename)}`);
 for(const t of (await db.query("select n.nspname,c.relname,t.tgname from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname in ('public','auth','storage')")).rows)
  await db.exec(`drop trigger ${ident(t.tgname)} on ${ident(t.nspname)}.${ident(t.relname)}`);
 await db.exec('create schema if not exists security_private');
 const rank=f=>f.name==='track_asset_object_names'?-2:f.name==='is_referenced_track_asset'?-1:0;
 for(const f of [...s.functions].sort((a,b)=>rank(a)-rank(b))) await db.exec(f.definition);
 for(const t of s.triggers.filter(t=>t.schema!=='storage'||t.name==='guard_referenced_media_version')) await db.exec(t.definition);
 for(const p of s.policies) await db.exec(`create policy ${ident(p.name)} on ${ident(p.schema)}.${ident(p.table)} as ${p.permissive} for ${p.command} to ${p.roles.map(ident).join(',')}${p.using?` using (${p.using})`:''}${p.check?` with check (${p.check})`:''}`);
 for(const t of s.tables.filter(t=>['public','rate_limit_private'].includes(t.schema)&&['r','p'].includes(t.kind)))
  await db.exec(`alter table ${ident(t.schema)}.${ident(t.name)} ${t.rls?'enable':'disable'} row level security`);
 for(const t of (await db.query("select schemaname,tablename from pg_tables where schemaname in ('public','storage','rate_limit_private')")).rows)
  await db.exec(`revoke all on ${ident(t.schemaname)}.${ident(t.tablename)} from anon,authenticated,service_role`);
 for(const g of s.grants.filter(g=>['anon','authenticated','service_role'].includes(g.grantee)&&(g.schema!=='storage'||['objects','buckets'].includes(g.table))))
  await db.exec(`grant ${g.privilege} on ${ident(g.schema)}.${ident(g.table)} to ${ident(g.grantee)}`);
}
export async function asActor(db,id,run,role='authenticated',sessionId,assurance='aal2') {
 if(!['authenticated','anon','service_role','submission_media_broker'].includes(role)) throw Error('Unknown fixture role');
 // An omitted customer session is a valid synthetic fixture. An explicitly empty
 // session remains empty so missing-session security negatives stay meaningful.
 const explicitSession=sessionId!==undefined;sessionId??='';
 let generatedSession=null;
 const fixtureRole=role==='authenticated'&&!sessionId?(await db.query('select role from public.user_profiles where id=$1',[id])).rows[0]?.role:null;
 if(role==='authenticated' && !sessionId && (fixtureRole==='admin'||['buyer','artist'].includes(fixtureRole)&&!explicitSession)) {
   generatedSession=randomUUID();sessionId=generatedSession;
   await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[sessionId,id]);
 }

 await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub',${quote(id||'')},false); select set_config('request.jwt.claim.role',${quote(role)},false); select set_config('request.jwt.claim.session_id',${quote(sessionId)},false); select set_config('request.jwt.claim.aal',${quote(assurance)},false)`);
 try { return await run(); } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub','',false); select set_config('request.jwt.claim.role','service_role',false); select set_config('request.jwt.claim.session_id','',false); select set_config('request.jwt.claim.aal','',false)"); if(generatedSession)await db.query('delete from auth.sessions where id=$1',[generatedSession]); }
}
export async function seedDatabase(db) {
 for(const [key,role] of [['a','artist'],['b','artist'],['buyer','buyer'],['admin','admin']])
  await db.exec(`insert into auth.users(id,email) values('${ids[key]}','${key}@fixture.invalid'); insert into user_profiles(id,email,role,full_name) values('${ids[key]}','${key}@fixture.invalid','${role}','Fixture ${key}')`);
 for(const key of ['a','b']) await db.exec(`insert into artist_profiles(user_id,artist_name,bio,payout_email) values('${ids[key]}','Artist ${key}','Public bio','private-${key}@fixture.invalid')`);
 await db.exec(`insert into buyer_profiles(user_id,company_name,industry_type,buyer_type,billing_email) values('${ids.buyer}','Fixture Buyer','Film','Supervisor','buyer@fixture.invalid'); update license_types set id='${ids.license}',default_price_cents=5000 where slug='digital-campaign'`);
 await db.exec(`insert into storage.objects(bucket_id,name,metadata,version) values('track-audio','${ids.a}/uploads/audio/live.wav','{"size":100}','v1')`);
 for(const [key,owner] of [['draft','a'],['live','a'],['otherTrack','b']]) await db.exec(`insert into tracks(id,artist_user_id,title,slug,genre,subgenre,bpm,musical_key,duration_seconds,release_year,audio_file_path,preview_file_path) values('${ids[key]}','${ids[owner]}','${key}','${key}','Electronic','Ambient',100,'C',120,2026,'${ids[owner]}/uploads/audio/${key}.wav','${ids[owner]}/uploads/previews/${key}.mp3'); insert into rights_holders(track_id,name,email,role_type,ownership_percent) values('${ids[key]}','Fixture rights holder','private-rights@fixture.invalid','owner',100); insert into track_license_options(track_id,license_type_id,price_cents,active) values('${ids[key]}','${ids.license}',5000,true)`);
 await db.exec(`update tracks set status='approved' where id='${ids.live}'`);
}
