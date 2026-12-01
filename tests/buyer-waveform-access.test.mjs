import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import * as waveform from '../lib/media/waveform.mjs';
import {loadAuthModule} from './helpers/auth-system-harness.mjs';
import {fixture,published,ids,service} from './helpers/catalog-management-fixture.mjs';
import {configureSyntheticPreview} from './helpers/immutable-source-fixture.mjs';
const track='66666666-6666-4666-8666-666666666666',asset='11111111-1111-4111-8111-111111111111';
function binary(){const b=Buffer.alloc(512+3000*4);const h=Buffer.from(JSON.stringify({encoding:'waveform_minmax_i16_v1',profile:'waveform-minmax-v1',points_per_second:100,duration_us:30000000,points:3000,source_sha256:'a'.repeat(64)}));b.writeUInt32LE(h.length);h.copy(b,4);return b;}
function httpFixture(options={}){
  const bytes=binary(),calls=[];
  const wave={asset_id:randomUUID(),bucket:'submission-derived',path:'private/waveform',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),version:'v1',source_sha256:'a'.repeat(64),start_sample:0,end_sample:480000,sample_rate:16000,duration_us:30000000,preview_asset_id:options.wrongAsset?randomUUID():asset};
  const preview={asset_id:asset,bucket:'submission-derived',path:'private/preview',bytes:100,sha256:'a'.repeat(64),version:'v1',mime:'audio/mp4'};
  let reads=0;
  const loaded=loadAuthModule('services/buyer/preview.ts',{'server-only':{},'node:crypto':{createHash},'@/lib/media/waveform.mjs':waveform,'@/services/auth/authorization':{requireAccountScope:async()=>{if(options.denied)throw Error();return {supabase:'scoped',user:{id:'buyer'}};}},'@/services/supabase/admin':{createAdminSupabaseClient:()=> 'admin'},'@/services/delivery/server':{readPrivateArtifact:async()=>{reads++;return options.corrupt?Buffer.from('bad'):bytes;}},'./marketplace':{marketplaceRpc:async(client,name)=>{
    calls.push(name);if(name==='marketplace_preview_check'){if(options.revoked&&calls.length>2)throw Error();return 'session';}
    const value=name==='marketplace_waveform_locator'?wave:preview;return options.replaced&&calls.length>3?{...value,version:'v2'}:value;
  }}});
  return {loaded,calls,get reads(){return reads;}};
}
test('descriptor binds both URLs to one preview asset and never reads private bytes',async()=>{
  const f=httpFixture(),r=await f.loaded.buyerPreview(new Request(`https://tse.invalid/api/buyer/preview/${track}?kind=descriptor`),track),d=await r.json();
  assert.equal(d.previewUrl,`/api/buyer/preview/${track}?asset=${asset}`);assert.equal(d.waveformUrl,`/api/buyer/preview/${track}?kind=waveform&asset=${asset}`);
  assert.equal(f.reads,0);assert.doesNotMatch(JSON.stringify(d),/private|bucket|sha256|version/);
});
test('waveform returns only bounded preview envelope after integrity and authorization postflight',async()=>{
  const f=httpFixture(),r=await f.loaded.buyerPreview(new Request(`https://tse.invalid/api/buyer/preview/${track}?kind=waveform&asset=${asset}`),track),body=await r.json();
  assert.equal(body.encoding,'tse-preview-envelope-v1');assert.equal(body.points.length,600);assert.equal(body.duration_us,30000000);assert.equal(f.reads,1);
  assert.doesNotMatch(JSON.stringify(body),/private|bucket|source|sha256|asset_id|version/);assert.match(r.headers.get('cache-control'),/no-store/);
});
test('unbound, stale, corrupt, revoked and replaced waveform requests fail closed',async()=>{
  const url=`https://tse.invalid/api/buyer/preview/${track}?kind=waveform&asset=${asset}`;
  for(const options of [{denied:true},{wrongAsset:true},{corrupt:true},{revoked:true},{replaced:true}])await assert.rejects(httpFixture(options).loaded.buyerPreview(new Request(url),track));
  const f=httpFixture();await assert.rejects(f.loaded.buyerPreview(new Request(url.replace('&asset='+asset,'')),track));assert.equal(f.reads,0);
});
test('database locator requires live Buyer session, approved current preview, private unchanged waveform object',async()=>{
  const db=await fixture();try{
    configureSyntheticPreview(db,{waveformBytes:48512});await published(db);
    const session=randomUUID();await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[session,ids.buyer]);
    const args=[ids.buyer,session,ids.live],locator=await service(db,'marketplace_waveform_locator',args);
    assert.equal(locator.bucket,'submission-derived');assert.equal(locator.bytes,48512);assert.equal(Number(locator.end_sample)-Number(locator.start_sample),30*48000);
    assert.ok(locator.preview_asset_id);assert.notEqual(locator.asset_id,locator.preview_asset_id);
    await assert.rejects(service(db,'marketplace_waveform_locator',[ids.a,session,ids.live]),e=>e.code==='42501');
    // Simulate provider-side version drift, not an authorized application mutation.
    await db.exec("alter table storage.objects disable trigger user");
    await db.query("update storage.objects set version='provider-drift' where id=(select storage_object_id from submission_media.assets where id=$1)",[locator.preview_asset_id]);
    await db.exec("alter table storage.objects enable trigger user");
    await assert.rejects(service(db,'marketplace_waveform_locator',args),e=>e.code==='42501');
    await db.query('delete from auth.sessions where id=$1',[session]);await assert.rejects(service(db,'marketplace_waveform_locator',args),e=>e.code==='42501');
  }finally{await db.close();}
});

test('candidate abandonment and saved clip draft preserve the exact published Buyer waveform locator',async()=>{
  const db=await fixture();try{
    const {artist,completeNext,revision}=await import('./helpers/music-uploads-fixture.mjs');
    configureSyntheticPreview(db,{waveformBytes:48512});await published(db);
    const session=randomUUID();await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[session,ids.buyer]);
    const args=[ids.buyer,session,ids.live];
    const before=await service(db,'marketplace_waveform_locator',args);
    const submission=(await db.query('select id from submission_media.submissions where track_id=$1',[ids.live])).rows[0].id;
    // The retained catalog helper makes a foundation reservation directly.
    // Model the matching normal workbench upload row for the linked master.
    await db.exec('update submission_media.capabilities set reservations_enabled=true');
    await db.query(`insert into submission_media.upload_files(asset_id,submission_id,role,label)
      select working_master_id,id,'master','Fixture master' from submission_media.submissions where id=$1`,[submission]);
    const candidate=await artist(db,'media_edit_candidate_reserve',[submission,'source_master','Replacement.wav',100,await revision(db,submission),randomUUID()]);
    assert.deepEqual(await service(db,'marketplace_waveform_locator',args),before);
    await artist(db,'media_edit_candidate_abandon',[submission,candidate.asset_id,await revision(db,submission)]);
    assert.deepEqual(await service(db,'marketplace_waveform_locator',args),before);
    await db.exec('update submission_media.capabilities set worker_enabled=true');
    const master=(await db.query(`select a.id,encode(a.sha256,'hex') sha256
      from submission_media.submissions s join submission_media.assets a on a.id=s.working_master_id where s.id=$1`,[submission])).rows[0];
    const clip=await artist(db,'media_edit_saved_preview',[submission,master.id,10000,40000,await revision(db,submission),randomUUID()]);
    await completeNext(db,{sourceMedia:{sha256:master.sha256}});
    assert.deepEqual(await service(db,'marketplace_waveform_locator',args),before);
    const waveform=(await db.query("select id from submission_media.assets where source_asset_id=$1 and kind='waveform'",[master.id])).rows[0].id;
    await artist(db,'media_edit_saved_commit',[submission,master.id,waveform,clip.asset_id,null,'draft',await revision(db,submission),randomUUID()]);
    assert.deepEqual(await service(db,'marketplace_waveform_locator',args),before);
  }finally{await db.close();}
});

test('published master draft reloads privately and review fails closed without changing either Buyer locator',async()=>{
  const db=await fixture();try{
    const {artist,completeNext,revision}=await import('./helpers/music-uploads-fixture.mjs');
    configureSyntheticPreview(db,{waveformBytes:48512});await published(db);
    await db.exec('update submission_media.capabilities set reservations_enabled=true,worker_enabled=true,foundation_reads_enabled=true');
    const submission=(await db.query('select id from submission_media.submissions where track_id=$1',[ids.live])).rows[0].id;
    await db.query(`insert into submission_media.upload_files(asset_id,submission_id,role,label)
      select working_master_id,id,'master','Fixture master' from submission_media.submissions where id=$1`,[submission]);
    const session=randomUUID();
    await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[session,ids.buyer]);
    const args=[ids.buyer,session,ids.live];
    const locators=async()=>[
      await service(db,'marketplace_preview_locator',[...args,'preview']),
      await service(db,'marketplace_waveform_locator',args)
    ];
    const before=await locators();
    const snapshot=()=>artist(db,'media_edit_track_snapshot',[ids.live]);
    const previous=await snapshot();
    const master=await artist(db,'media_edit_candidate_reserve',[submission,'source_master','Replacement.wav',100,await revision(db,submission),randomUUID()]);
    assert.deepEqual(await locators(),before);
    await db.query(`insert into storage.objects(bucket_id,name,owner_id,version,metadata)
      select bucket,object_path,$2,$3,'{"size":100}'::jsonb from submission_media.assets where id=$1`,[master.asset_id,ids.a,randomUUID()]);
    await artist(db,'media_edit_candidate_upload',[submission,master.asset_id,true]);
    await completeNext(db);
    await completeNext(db);
    const preview=await artist(db,'media_edit_candidate_preview',[submission,master.asset_id,0,30000,await revision(db,submission),randomUUID()]);
    await completeNext(db);
    assert.deepEqual(await locators(),before);
    const read=()=>artist(db,'media_edit_saved_read',[submission]);
    const pending=await read();
    assert.equal(pending.published_replacement_review,'unavailable');
    const waveform=pending.candidates.find(c=>c.asset.id===master.asset_id).waveform.id;
    const pkg=[submission,master.asset_id,waveform,preview.asset_id,null];
    await assert.rejects(artist(db,'media_edit_candidate_commit',[...pkg,'review',pending.revision,randomUUID()]),
      {code:'55000',message:'PUBLISHED_REPLACEMENT_REVIEW_UNAVAILABLE'});
    assert.deepEqual(await locators(),before);
    const command=[...pkg,'draft',pending.revision,randomUUID()];
    const result=await artist(db,'media_edit_candidate_commit',command);
    assert.equal(result.disposition,'published_owner_draft');
    assert.deepEqual(await artist(db,'media_edit_candidate_commit',command),result);
    const restored=await read();
    assert.deepEqual(restored.published_owner_draft,{...result.package,stale:false});
    assert.equal(restored.revision,result.revision);
    assert.equal(await artist(db,'media_master_can_play',[submission,result.package.master]),true);
    assert.deepEqual(await locators(),before);
    await assert.rejects(artist(db,'media_edit_candidate_commit',[...pkg,'review',restored.revision,randomUUID()]),
      {code:'55000',message:'PUBLISHED_REPLACEMENT_REVIEW_UNAVAILABLE'});
    assert.equal((await read()).revision,result.revision);
    assert.deepEqual(await locators(),before);
    const after=await snapshot();
    assert.deepEqual(after.saved,previous.saved);
    assert.deepEqual(after.active,previous.active);
    assert.equal(after.review_pending,previous.review_pending);
    assert.deepEqual((await db.query('select catalog_private.blockers($1) as blockers',[ids.live])).rows[0].blockers,[]);
  }finally{await db.close();}
});
