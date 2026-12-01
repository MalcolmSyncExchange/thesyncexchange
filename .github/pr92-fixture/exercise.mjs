import assert from 'node:assert/strict';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import http from 'node:http';
import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import pg from '/src/node_modules/pg/lib/index.js';
import {ids,seedDatabase} from '/src/tests/helpers/artist-baseline-db.mjs';
import {asActor,published} from '/src/tests/helpers/catalog-management-fixture.mjs';
import {registerNativeFixtureSource} from '/src/tests/helpers/immutable-source-fixture.mjs';
import {brokerServer} from '/src/services/media-broker/server.mjs';
import {DispatchAuthority} from '/src/services/media-broker/dispatcher.mjs';
import {StagingStorage} from '/src/services/media-broker/storage.mjs';
import {STAGING} from '/src/services/media-broker/common.mjs';

const sql=new pg.Client({host:'db',user:'supabase_admin',password:process.env.DB_PASSWORD,database:'postgres'});
const pool=new pg.Pool({host:'db',user:'fixture_broker',password:process.env.BROKER_PASSWORD,database:'postgres',options:'-c role=submission_media_broker'});
process.umask(0o007);
const db={
 query:(q,p)=>sql.query(q,p),
 async exec(q){
  // Translate the repository fixture's individual JWT settings for real Supabase Auth.
  const result=await sql.query(q);
  if(q.includes("set_config('request.jwt.claim.aal'")){
   await sql.query(`select set_config('request.jwt.claims',jsonb_strip_nulls(jsonb_build_object(
    'role',nullif(current_setting('request.jwt.claim.role',true),''),
    'sub',nullif(current_setting('request.jwt.claim.sub',true),''),
    'session_id',nullif(current_setting('request.jwt.claim.session_id',true),''),
    'aal',nullif(current_setting('request.jwt.claim.aal',true),'')
   ))::text,false)`);
  }
  return result;
 }
};
const digest=b=>createHash('sha256').update(b).digest('hex');
function jwt(role,sub,session_id){
 const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const h=b64({alg:'HS256',typ:'JWT'})+'.'+b64({role,sub,session_id,aal:'aal1',aud:'authenticated',exp:Math.floor(Date.now()/1000)+900});
 return h+'.'+createHmac('sha256',process.env.FIXTURE_JWT).update(h).digest('base64url');
}
const service=jwt('service_role');
const dispatcherToken=randomBytes(32).toString('hex'),workerToken=randomBytes(32).toString('hex');
const tokenMatch=(header,token)=>typeof header==='string'&&header.length===token.length+7&&timingSafeEqual(Buffer.from(header),Buffer.from('Bearer '+token));
const config={MEDIA_ENV:'security-staging',GCP_PROJECT:'tse-security-staging-media',SUPABASE_REF:STAGING,SUPABASE_URL:'https://'+STAGING+'.supabase.co',BROKER_URL:'https://media-broker-staging-123456.us-east5.run.app',BROKER_AUDIENCE:'https://media-broker-staging-123456.us-east5.run.app',WORKER_SUBJECT:'111111111',WORKER_EMAIL:'media-worker-staging@tse-security-staging-media.iam.gserviceaccount.com',DISPATCHER_SUBJECT:'222222222',DISPATCHER_EMAIL:'media-dispatcher-staging@tse-security-staging-media.iam.gserviceaccount.com',SCRATCH:'/work'};
const storageFetch=(target,options)=>{
 const url=new URL(target);
 assert.equal(url.origin,config.SUPABASE_URL);
 assert.ok(url.pathname.startsWith('/storage/v1/object/'));
 return fetch('http://storage:5000'+url.pathname.replace('/storage/v1',''),options);
};
const server=brokerServer({config,pool,dispatcher:new DispatchAuthority(pool),
 identity:{verify:async header=>{
  if(tokenMatch(header,workerToken))return{role:'worker',subject:config.WORKER_SUBJECT};
  if(tokenMatch(header,dispatcherToken))return{role:'dispatcher',subject:config.DISPATCHER_SUBJECT};
  throw Error('Fixture authorization denied');
 }},
 storageFactory:(authority,lease)=>new StagingStorage(service,()=>authority.inspectOutput(lease),storageFetch),
 log:x=>{if(x.code)console.log('Broker status',x.code);}
});
let phase='database connection';
try {
 await sql.connect();
 await sql.query("select set_config('request.jwt.claim.role','service_role',false)");
 await sql.query("insert into storage.buckets(id,name,public) values ('submission-source','submission-source',false),('submission-derived','submission-derived',false),('submission-artwork','submission-artwork',false),('rights-evidence','rights-evidence',false),('purchase-assets','purchase-assets',false),('track-audio','track-audio',false) on conflict do nothing");
 await seedDatabase(db);
 await sql.query('update submission_media.capabilities set reservations_enabled=true,worker_enabled=true,activation_enabled=true,foundation_reads_enabled=true');
 const sessions={};
 for(const id of [ids.a,ids.b,ids.buyer]){
  sessions[id]=randomUUID();
  await sql.query('insert into auth.sessions(id,user_id) values($1,$2)',[sessions[id],id]);
 }
 const owner=jwt('authenticated',ids.a,sessions[ids.a]),buyer=jwt('authenticated',ids.buyer,sessions[ids.buyer]);
 const other=jwt('authenticated',ids.b,sessions[ids.b]);
 const call=async(name,args,token=owner,expected=200)=>{
  const res=await fetch('http://rest:3000/rpc/'+name,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(args)});
  const result=await res.json();
  if(res.status!==expected)throw Error(name+' status='+res.status+' code='+result?.code);
  return result;
 };
 const rev=async id=>Number((await sql.query('select revision from submission_media.submissions where id=$1',[id])).rows[0].revision);
 const object=(bucket,path)=>'http://storage:5000/object/'+bucket+'/'+path.split('/').map(encodeURIComponent).join('/');
 const stored=async locator=>{
  const r=await fetch(object(locator.bucket,locator.path),{headers:{authorization:'Bearer '+service}});
  assert.equal(r.status,200);
  const bytes=Buffer.from(await r.arrayBuffer());
  assert.equal(bytes.length,Number(locator.bytes));
  assert.equal(digest(bytes),locator.sha256);
  return [locator.asset_id,locator.version,digest(bytes)];
 };
 const wav=freq=>{
  const frames=48000*32, w=Buffer.alloc(44+2*frames);
  w.write('RIFF',0);w.writeUInt32LE(w.length-8,4);w.write('WAVEfmt ',8);w.writeUInt32LE(16,16);
  w.writeUInt16LE(1,20);w.writeUInt16LE(1,22);w.writeUInt32LE(48000,24);w.writeUInt32LE(96000,28);
  w.writeUInt16LE(2,32);w.writeUInt16LE(16,34);w.write('data',36);w.writeUInt32LE(frames*2,40);
  for(let i=0;i<frames;i++)w.writeInt16LE(Math.round(2400*Math.sin(i*Math.PI*2*freq/48000)),44+2*i);
  return w;
 };
 await new Promise(resolve=>server.listen('/fixture/broker.sock',resolve));
 let sequence=0;
 const rpc=(path,data)=>new Promise((resolve,reject)=>{
  const req=http.request({socketPath:'/fixture/broker.sock',path,method:'POST',headers:{authorization:'Bearer '+dispatcherToken,'content-type':'application/json'}},res=>{
   let raw='';res.setEncoding('utf8');res.on('data',chunk=>raw+=chunk);
   res.on('end',()=>{try{assert.equal(res.statusCode,200,path);resolve(JSON.parse(raw));}catch(error){reject(error);}});
  });
  req.on('error',reject);req.end(JSON.stringify(data));
 });
 const build='sha256:'+process.env.WORKER_IMAGE_ID.replace(/^sha256:/,'');
 async function job(type,asset){
  const j=(await sql.query("select * from submission_media.jobs where asset_id=$1 and job_type=$2 and state='queued'",[asset,type])).rows[0];
  assert.ok(j);
  const p=await rpc('/dispatch',{job_id:j.id,asset_id:j.asset_id,job_type:j.job_type,profile:j.profile_version,state:j.state,attempt:j.attempt,correlation_id:randomUUID()});
  const execution='projects/tse-security-staging-media/locations/us-east5/jobs/media-worker-staging/executions/fixture-'+p.permit_id;
  await rpc('/bind',{permit_id:p.permit_id,execution_name:execution});
  phase='confined '+type;
  const n=++sequence;
  const message={config:{...config,EXECUTION_PERMIT_ID:p.permit_id,EXECUTION_NAME:execution},token:workerToken,build};
  await writeFile('/fixture/job.tmp',JSON.stringify(message),{mode:0o640});
  await rename('/fixture/job.tmp','/fixture/job-'+n);
  const deadline=Date.now()+30000;
  let outcome;
  while(!outcome&&Date.now()<deadline){
   try{outcome=JSON.parse(await readFile('/fixture/result-'+n,'utf8'));}
   catch(error){if(error.code!=='ENOENT')throw error;await delay(200);}
  }
  if(!outcome?.ok)throw Error(outcome?.code??'Worker result timed out');
  const done=(await sql.query('select state,attempt from submission_media.jobs where id=$1',[j.id])).rows[0];
  assert.deepEqual(done,{state:'succeeded',attempt:1});
  console.log('Verified fenced job',type);
 }
 phase='authenticated Storage upload and targeted worker';
 const submission=(await call('media_create_submission',{p_key:randomUUID(),p_track:ids.live})).submission_id;
 async function processPackage(candidate){
  const bytes=wav(candidate?660:440);
  const common={p_submission:submission,p_filename:'Synthetic.wav',p_bytes:bytes.length,p_revision:await rev(submission),p_key:randomUUID()};
  const reserved=candidate?await call('media_edit_candidate_reserve',{...common,p_kind:'source_master'}):
   await call('media_upload_reserve',{...common,p_role:'master',p_label:'Fixture master',p_replaces:null});
  const ref={p_submission:submission,p_asset:reserved.asset_id};
  const dest=candidate?await call('media_edit_candidate_upload',{...ref,p_observe:false}):await call('media_upload_destination',ref);
  assert.equal(dest.path.split('/')[0],ids.a);
  const url=object(dest.bucket,dest.path);
  const write=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+owner,'content-type':'audio/wav','x-upsert':'false'},body:bytes});
  assert.equal(write.status,200);
  const input=await fetch(url,{headers:{authorization:'Bearer '+service}});
  assert.equal(input.status,200);
  assert.deepEqual(Buffer.from(await input.arrayBuffer()),bytes);
  assert.ok(!(await fetch(url.replace('/object/','/object/public/'))).ok);
  if(candidate)await call('media_edit_candidate_upload',{...ref,p_observe:true});
  else await call('media_upload_confirm',ref);
  await job('source_validation',reserved.asset_id);
  const waveform=(await sql.query("select id from submission_media.assets where source_asset_id=$1 and kind='waveform'",[reserved.asset_id])).rows[0].id;
  await job('waveform_generation',waveform);
  if(!candidate)await call('media_select_preview_region',{p_submission:submission,p_master:reserved.asset_id,p_start_ms:0,p_end_ms:30000,p_revision:await rev(submission),p_key:randomUUID()});
  const preview=candidate?await call('media_edit_candidate_preview',{...ref,p_start:1000,p_end:31000,p_revision:await rev(submission),p_key:randomUUID()}):
   await call('media_request_preview',{p_submission:submission,p_revision:await rev(submission),p_key:randomUUID()});
  await job('preview_generation',preview.asset_id);
  return {master:reserved.asset_id,waveform,preview:preview.asset_id};
 }
 const old=await processPackage(false);
 phase='synthetic publication';
 await call('media_accept_asset',{p_submission:submission,p_asset:old.preview,p_revision:await rev(submission),p_key:randomUUID()});
 const review=await call('media_request_master_review',{p_submission:submission,p_master:old.master,p_preview:old.preview,p_revision:await rev(submission),p_key:randomUUID()});
 const hash=(await sql.query("select encode(package_hash,'hex') hash from submission_media.master_reviews where id=$1",[review.review_id])).rows[0].hash;
 const r=await rev(submission);
 await asActor(db,ids.admin,()=>sql.query('select public.media_decide_master_review($1,true,$2,$3,$4)',[review.review_id,hash,r,randomUUID()]));
 registerNativeFixtureSource(db,{submission,master:old.master,preview:old.preview,review:review.review_id});
 // Align only synthetic catalog metadata with the actual worker measurement.
 const baseline=(await sql.query(`select ceil(m.duration_us/1000000.0)::int seconds,
  s.current_master_id,s.working_master_id,s.current_preview_id
  from submission_media.submissions s join submission_media.assets m on m.id=s.current_master_id
  where s.id=$1`,[submission])).rows[0];
 assert.deepEqual(baseline,{seconds:32,current_master_id:old.master,working_master_id:old.master,current_preview_id:old.preview});
 await sql.query('update public.tracks set duration_seconds=$1 where id=$2',[baseline.seconds,ids.live]);
 await published(db);
 const buyerArgs={p_actor:ids.buyer,p_session:sessions[ids.buyer],p_track:ids.live};
 const locators=async()=>[
  await stored(await call('marketplace_preview_locator',{...buyerArgs,p_kind:'preview'},service)),
  await stored(await call('marketplace_waveform_locator',buyerArgs,service))
 ];
 const before=await locators();
 phase='staged replacement';
 const replacement=await processPackage(true);
 assert.deepEqual(await locators(),before);
 assert.equal(await call('media_upload_can_play',{p_submission:submission,p_asset:replacement.preview}),true);
 await call('media_upload_can_play',{p_submission:submission,p_asset:replacement.preview},buyer,403);
 await call('media_upload_can_play',{p_submission:submission,p_asset:replacement.preview},other,403);
 const result=await call('media_edit_candidate_commit',{p_submission:submission,p_master:replacement.master,p_waveform:replacement.waveform,p_preview:replacement.preview,p_artwork:null,p_mode:'draft',p_revision:await rev(submission),p_key:randomUUID()});
 assert.equal(result.disposition,'published_owner_draft');
 assert.deepEqual(await locators(),before);
 const loaded=await call('media_edit_saved_read',{p_submission:submission});
 assert.equal(loaded.published_owner_draft.master,replacement.master);
 console.log('PASS exact Buyer clip and waveform bytes through privately saved owner replacement',JSON.stringify(before));
} catch(e) {
 console.error('Fixture failed at',phase,e.code??e.constructor.name,String(e.message).replace(/postgres(?:ql)?:\/\/\S+/g,'[redacted]').slice(0,240));
 process.exitCode=1;
} finally {
 if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await pool.end();await sql.end();
}
