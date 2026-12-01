import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  artist, asActor, completeNext, create, ids, invoke, observed, readyPackage,
  reserve, revision, uploadsFixture
} from './helpers/music-uploads-fixture.mjs';

async function withDatabase(run) {
  const db = await uploadsFixture();
  try { await run(db); } finally { await db.close(); }
}

const snapshot = (db, track = ids.live) => artist(db, 'media_edit_track_snapshot', [track]);

test('snapshot distinguishes an owned unlinked track from denied or unavailable reads', () => withDatabase(async db => {
  assert.deepEqual(await snapshot(db), { status: 'unlinked' });
  for (const track of [ids.otherTrack, randomUUID()]) {
    await assert.rejects(snapshot(db, track), { code: '42501' });
  }
  for (const actor of [ids.b, ids.buyer, ids.admin]) {
    await assert.rejects(asActor(db, actor, () => invoke(db, 'media_edit_track_snapshot', [ids.live])), { code: '42501' });
  }
  await assert.rejects(asActor(db, ids.a, () => invoke(db, 'media_edit_track_snapshot', [ids.live]), 'authenticated', ''), { code: '42501' });
  await assert.rejects(asActor(db, null, () => invoke(db, 'media_edit_track_snapshot', [ids.live]), 'anon'), { code: '42501' });
  await assert.rejects(asActor(db, ids.a, () => invoke(db, 'media_edit_track_snapshot', [ids.live]), 'service_role'), { code: '42501' });
  await db.exec('update submission_media.capabilities set foundation_reads_enabled=false');
  await assert.rejects(snapshot(db), { code: '55000' });
}));

test('snapshot keeps saved media and approved media separate and version-bound', () => withDatabase(async db => {
  const submission = await create(db, ids.live);
  const original = await readyPackage(db, submission);
  const pending = await artist(db, 'media_upload_submit', [submission, await revision(db, submission), randomUUID()]);
  const waiting = await snapshot(db);
  assert.equal(waiting.review_pending, true);
  assert.equal(waiting.saved.master.id, original.master);
  assert.equal(waiting.saved.waveform.source_id, original.master);
  assert.equal(waiting.saved.preview.id, original.preview);
  assert.equal(waiting.active.master, null);

  const { rows: [{ hash }] } = await db.query(
    "select encode(package_hash,'hex') as hash from submission_media.master_reviews where id=$1", [pending.review_id]
  );
  const currentRevision = await revision(db, submission);
  await asActor(db, ids.admin, () => invoke(db, 'media_decide_master_review',
    [pending.review_id, true, hash, currentRevision, randomUUID()]));
  const artwork = await reserve(db, submission, 'artwork');
  await observed(db, submission, artwork.asset_id);
  await completeNext(db);
  await artist(db, 'media_accept_asset', [submission, artwork.asset_id, await revision(db, submission), randomUUID()]);

  const saved = await snapshot(db);
  assert.equal(saved.status, 'linked');
  assert.equal(saved.submission_id, submission);
  assert.equal(saved.review_pending, false);
  assert.equal(saved.saved.artwork.id, artwork.asset_id);
  assert.deepEqual(saved.active, {
    master: saved.saved.master, waveform: saved.saved.waveform, preview: saved.saved.preview, artwork: saved.saved.artwork
  });
  assert.deepEqual(saved.saved.selection, { start_ms: 0, end_ms: 30000 });
  const replacement = await reserve(db, submission);
  const after = await snapshot(db);
  assert.equal(after.saved.master.id, replacement.asset_id);
  assert.equal(after.saved.waveform, null);
  assert.equal(after.saved.preview, null);
  assert.equal(after.saved.selection, null);
  assert.deepEqual(after.active, saved.active);
  assert.equal(after.revision, await revision(db, submission));
  assert.doesNotMatch(JSON.stringify(after), /object_path|storage_object_id|storage_version|lease_token|submission-source/);
}));

const reserveCandidate = (db, submission, kind, version, key, filename = kind === 'artwork' ? 'Candidate.png' : 'Candidate.wav', bytes = 100) =>
  artist(db, 'media_edit_candidate_reserve', [submission, kind, filename, bytes, version, key]);

async function uploadedCandidate(db, submission, asset, owner = ids.a) {
  await db.query(`insert into storage.objects(bucket_id,name,owner_id,version,metadata)
    select bucket,object_path,$2,$3,'{"size":100}'::jsonb from submission_media.assets where id=$1`, [asset,owner,randomUUID()]);
  return artist(db, 'media_edit_candidate_upload', [submission, asset, true]);
}

test('candidate reservation, broker processing and preview generation leave the saved package untouched', () => withDatabase(async db => {
  const submission = await create(db, ids.live);
  const original = await readyPackage(db, submission);
  const baseline = await snapshot(db);
  const version = await revision(db, submission);
  const key = randomUUID();
  const candidate = await reserveCandidate(db, submission, 'source_master', version, key);
  assert.deepEqual(await reserveCandidate(db, submission, 'source_master', version, key), candidate);
  await assert.rejects(reserveCandidate(db, submission, 'source_master', version, key, 'Different.wav'), { code: '22023' });
  await assert.rejects(reserveCandidate(db, submission, 'source_master', version, randomUUID()), { code: '40001' });
  await assert.rejects(reserveCandidate(db, submission, 'source_master', candidate.revision, randomUUID()), { code: '22023' });
  await assert.rejects(asActor(db, ids.b, () => invoke(db, 'media_edit_candidate_upload', [submission,candidate.asset_id,false])), { code: '42501' });
  await assert.rejects(artist(db, 'media_upload_destination', [submission,candidate.asset_id]), { code: '42501' });
  assert.equal((await artist(db, 'media_edit_candidate_upload', [submission,candidate.asset_id,false])).upsert, false);
  await uploadedCandidate(db, submission, candidate.asset_id);
  await completeNext(db);
  await completeNext(db);
  const args = [submission,candidate.asset_id,0,30000,await revision(db,submission),randomUUID()];
  const preview = await artist(db,'media_edit_candidate_preview',args);
  assert.deepEqual(await artist(db,'media_edit_candidate_preview',args),preview);
  await completeNext(db);
  const assets = (await db.query('select kind,technical_state from submission_media.assets where id=$1 or source_asset_id=$1 order by kind',[candidate.asset_id])).rows;
  assert.deepEqual(assets.map(a=>[a.kind,a.technical_state]),[['buyer_preview','ready'],['source_master','ready'],['waveform','ready']]);
  const after = await snapshot(db);
  assert.deepEqual(after.saved,baseline.saved);
  assert.deepEqual(after.active,baseline.active);
  assert.equal(await artist(db,'media_upload_can_play',[submission,original.preview]),true);
  await assert.rejects(artist(db,'media_accept_asset',[submission,preview.asset_id,after.revision,randomUUID()]),{code:'22023'});
}));

test('candidate artwork stays private, ordinary edits stale the candidate, and abandonment is idempotent', () => withDatabase(async db => {
  const submission = await create(db, ids.live);
  await readyPackage(db, submission);
  const baseline = await snapshot(db);
  await assert.rejects(reserveCandidate(db,submission,'artwork',baseline.revision,randomUUID(),'Huge.png',10000001),{code:'22023'});
  const artwork = await reserveCandidate(db,submission,'artwork',baseline.revision,randomUUID());
  await uploadedCandidate(db,submission,artwork.asset_id);
  await completeNext(db);
  assert.equal((await db.query('select technical_state from submission_media.assets where id=$1',[artwork.asset_id])).rows[0].technical_state,'ready');
  await assert.rejects(artist(db,'media_accept_asset',[submission,artwork.asset_id,await revision(db,submission),randomUUID()]),{code:'42501'});
  await db.query('update public.tracks set title=$1 where id=$2',['Changed elsewhere',ids.live]);
  await assert.rejects(artist(db,'media_edit_candidate_upload',[submission,artwork.asset_id,true]),{code:'40001'});
  const args = [submission,artwork.asset_id,await revision(db,submission)];
  const abandoned = await artist(db,'media_edit_candidate_abandon',args);
  assert.deepEqual(await artist(db,'media_edit_candidate_abandon',args),abandoned);
  await assert.rejects(artist(db,'media_edit_candidate_upload',[submission,artwork.asset_id,true]),{code:'42501'});
  assert.deepEqual((await snapshot(db)).saved,baseline.saved);
}));

test('matching candidate commits once into the existing review workflow, including ready artwork', () => withDatabase(async db => {
  const submission = await create(db, ids.live);
  await readyPackage(db, submission);
  const saved = await snapshot(db);
  const master = await reserveCandidate(db,submission,'source_master',saved.revision,randomUUID());
  const artwork = await reserveCandidate(db,submission,'artwork',master.revision,randomUUID());
  await uploadedCandidate(db,submission,master.asset_id);
  await completeNext(db);
  await completeNext(db);
  await uploadedCandidate(db,submission,artwork.asset_id);
  await completeNext(db);
  const preview = await artist(db,'media_edit_candidate_preview',[submission,master.asset_id,0,30000,await revision(db,submission),randomUUID()]);
  await completeNext(db);
  const state = await artist(db,'media_edit_candidate_read',[submission]);
  const waveform = state.candidates.find(c=>c.asset.id===master.asset_id).waveform;
  assert.equal(await artist(db,'media_master_can_play',[submission,master.asset_id]),true);
  assert.equal(await artist(db,'media_upload_can_play',[submission,waveform.id]),true);
  assert.equal(await artist(db,'media_upload_can_play',[submission,preview.asset_id]),true);
  await assert.rejects(asActor(db,ids.b,()=>invoke(db,'media_upload_can_play',[submission,preview.asset_id])),{code:'42501'});
  await assert.rejects(asActor(db,ids.buyer,()=>invoke(db,'media_master_can_play',[submission,master.asset_id])),{code:'42501'});
  const key = randomUUID();
  const args = [submission,master.asset_id,waveform.id,preview.asset_id,artwork.asset_id,'review',state.revision,key];
  await assert.rejects(artist(db,'media_edit_candidate_commit',[...args.slice(0,3),saved.saved.preview.id,...args.slice(4)]),{code:'22023'});
  await assert.rejects(artist(db,'media_edit_candidate_commit',[...args.slice(0,6),state.revision-1,key]),{code:'40001'});
  assert.deepEqual((await snapshot(db)).saved,saved.saved);
  const result = await artist(db,'media_edit_candidate_commit',args);
  assert.deepEqual(await artist(db,'media_edit_candidate_commit',args),result);
  assert.ok(result.review_id);
  const after = await snapshot(db);
  assert.equal(after.review_pending,true);
  assert.equal(after.saved.master.id,master.asset_id);
  assert.equal(after.saved.preview.id,preview.asset_id);
  assert.equal(after.saved.artwork.id,artwork.asset_id);
  assert.equal(after.active.master,saved.active.master);
  assert.equal(after.active.preview,saved.active.preview);
  assert.deepEqual((await artist(db,'media_edit_candidate_read',[submission])).candidates,[]);
}));

test('failed candidate processing can be abandoned and a fresh package saved as draft', () => withDatabase(async db => {
  const submission = await create(db, ids.live);
  await readyPackage(db, submission);
  const saved = await snapshot(db);
  const failed = await reserveCandidate(db,submission,'source_master',saved.revision,randomUUID());
  await uploadedCandidate(db,submission,failed.asset_id);
  await completeNext(db,{error:'temporary_system_error'});
  const failedState = await artist(db,'media_edit_candidate_read',[submission]);
  assert.equal(failedState.candidates[0].jobs[0].state,'retry_wait');
  await assert.rejects(artist(db,'media_edit_candidate_retry',[submission,failed.asset_id,randomUUID(),failedState.revision,randomUUID()]),{code:'42501'});
  assert.deepEqual((await snapshot(db)).saved,saved.saved);
  await artist(db,'media_edit_candidate_abandon',[submission,failed.asset_id,failedState.revision]);

  const master = await reserveCandidate(db,submission,'source_master',await revision(db,submission),randomUUID());
  await uploadedCandidate(db,submission,master.asset_id);
  await completeNext(db);
  await completeNext(db);
  const preview = await artist(db,'media_edit_candidate_preview',[submission,master.asset_id,0,30000,await revision(db,submission),randomUUID()]);
  await completeNext(db);
  const state = await artist(db,'media_edit_candidate_read',[submission]);
  const waveform = state.candidates[0].waveform;
  const result = await artist(db,'media_edit_candidate_commit',
    [submission,master.asset_id,waveform.id,preview.asset_id,null,'draft',state.revision,randomUUID()]);
  assert.equal(result.mode,'draft');
  const after = await snapshot(db);
  assert.equal(after.review_pending,false);
  assert.equal(after.track_status,saved.track_status);
  assert.equal(after.saved.master.id,master.asset_id);
  assert.equal(after.saved.preview.id,preview.asset_id);
  assert.deepEqual(after.active,saved.active);
}));
