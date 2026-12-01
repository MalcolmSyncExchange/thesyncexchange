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
