// Production Next with a loopback Auth/PostgREST fixture. No hosted writes or real media.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { mkdir, open } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { startAuthFixture, anonKey, serviceKey } from "../tests/helpers/auth-provider-fixture.mjs";

const output = path.resolve(process.env.TSE_ARTIST_TEST_OUTPUT_DIR || "/private/tmp/tse-artist-edit-track-browser");
await mkdir(output, { recursive: true });
const probe = net.createServer();
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;

const trackId = "40411111-1111-4111-8111-111111111111";
const mediaId = "40422222-2222-4222-8222-222222222222";
const version = "2026-11-29T06:00:00.000Z";
const detail = "/artist/tracks/synthetic-midnight-drive";
const edit = detail + "/edit";
const licenses = [
  { id: "40433333-3333-4333-8333-333333333331", slug: "digital-campaign", name: "Digital campaign", default_price_cents: 120000, active: true },
  { id: "40433333-3333-4333-8333-333333333332", slug: "broadcast", name: "Broadcast", default_price_cents: 480000, active: true },
  { id: "40433333-3333-4333-8333-333333333333", slug: "exclusive-buyout", name: "Exclusive", default_price_cents: 1800000, active: true },
];
const track = {
  id: trackId, title: "Synthetic Midnight Drive", slug: "synthetic-midnight-drive",
  description: "A driving instrumental with a slow build and a clear, spacious finish.",
  genre: "Electronic", subgenre: "Ambient", moods: ["Focused", "Hopeful"],
  bpm: 112, musical_key: "Am", duration_seconds: 193, release_year: 2025,
  instrumental: true, vocals: false, explicit: false, lyrics: "", status: "draft",
  created_at: version, updated_at: version,
  rights_holders: [
    { id: "40444444-4444-4444-8444-444444444444", name: "Synthetic Writer", email: "writer@fixture.invalid", role_type: "writer", ownership_percent: 60, approval_status: "pending" },
    { id: "40455555-5555-4555-8555-555555555555", name: "Synthetic Publisher", email: "publisher@fixture.invalid", role_type: "publisher", ownership_percent: 40, approval_status: "pending" },
  ],
  track_license_options: licenses.map((license, i) => ({ id: license.id, license_type_id: license.id,
    active: true, price_cents: [150000, 500000, 1950000][i], license_types: license })),
};
const privateSeconds = 60;
const master = { id: "40466666-6666-4666-8666-666666666666", kind: "source_master", state: "ready",
  duration_us: privateSeconds * 1000000, filename: "Synthetic Midnight Drive master.wav", accepted: true };
const waveform = { id: "40477777-7777-4777-8777-777777777777", kind: "waveform", state: "ready", source_id: master.id, accepted: true };
const generated = { id: "40488888-8888-4888-8888-888888888888", kind: "buyer_preview", state: "ready", source_id: master.id,
  duration_us: 30000000, start_ms: 12000, end_ms: 42000, accepted: true };
const derivedPath = "fixture/" + waveform.id;
const stagedMaster = { ...master, id: "40441111-1111-4111-8111-111111111111", accepted: false, filename: "Staged midnight.wav" };
const stagedWaveform = { ...waveform, id: "40442222-2222-4222-8222-222222222222", accepted: false, source_id: stagedMaster.id };
const stagedClip = { ...generated, id: "40443333-3333-4333-8333-333333333333", accepted: false, source_id: stagedMaster.id };
const stagedJob = { id: "40445555-5555-4555-8555-555555555555", state: "failed", asset_id: stagedClip.id, retryable: true, attempt: 1, max_attempts: 3 };
const savedClipAsset = { ...generated, id: "40446666-1111-4111-8111-111111111111", accepted: false };
const savedClipJob = { id: "40446666-2222-4222-8222-222222222222", state: "failed", retryable: true };
const stagedArtwork = { id: "40449999-1111-4111-8111-111111111111", kind: "artwork", state: "ready",
  filename: "Replacement sunset.png", accepted: false };
let clipCandidate = null;
let artworkCandidate = null;
let published = false;
let publishedDraft = null;
const stagedDerivedPath = "fixture/" + stagedWaveform.id;
let candidate = null;
let candidateRevision = 3;
let reservation;
let simulateReserveLoss = false;
let bytesUploaded = 0;
const mediaWrites = [];

const waveformBytes = Buffer.alloc(512 + privateSeconds * 100 * 4);
const waveformHeader = Buffer.from(JSON.stringify({ encoding: "waveform_minmax_i16_v1", profile: "waveform-minmax-v1",
  points_per_second: 100, duration_us: master.duration_us, points: privateSeconds * 100, source_sha256: "a".repeat(64) }));
waveformBytes.writeUInt32LE(waveformHeader.length, 0);
waveformHeader.copy(waveformBytes, 4);
for (let point = 0; point < privateSeconds * 100; point++) {
  const amplitude = Math.floor(300 + 7000 * Math.abs(Math.sin(point * .031) * Math.cos(point * .91)));
  waveformBytes.writeInt16LE(-amplitude, 512 + point * 4);
  waveformBytes.writeInt16LE(amplitude, 514 + point * 4);
}
const originalWav = Buffer.alloc(44 + privateSeconds * 8000 * 2);
originalWav.write("RIFF", 0); originalWav.writeUInt32LE(originalWav.length - 8, 4); originalWav.write("WAVEfmt ", 8);
originalWav.writeUInt32LE(16, 16); originalWav.writeUInt16LE(1, 20); originalWav.writeUInt16LE(1, 22);
originalWav.writeUInt32LE(8000, 24); originalWav.writeUInt32LE(16000, 28);
originalWav.writeUInt16LE(2, 32); originalWav.writeUInt16LE(16, 34);
originalWav.write("data", 36); originalWav.writeUInt32LE(originalWav.length - 44, 40);
const syntheticOriginalUrl = "https://private-media.fixture.invalid/original.wav";
const art = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><defs><linearGradient id="g"><stop stop-color="#182849"/><stop offset="1" stop-color="#0d787d"/></linearGradient></defs><rect width="320" height="320" fill="url(#g)"/><circle cx="178" cy="142" r="79" fill="#ffd0a9" opacity=".82"/><path d="M0 252 L119 151 L208 210 L320 128 L320 320 H0 Z" fill="#152c43"/></svg>')).png().toBuffer();
const replacementArt = await sharp({ create: { width: 320, height: 320, channels: 3, background: "#c07645" } }).png().toBuffer();
let managedState = {
  submission_id: mediaId, track_id: trackId, track_slug: track.slug, revision: 3,
  source: master, current_source: master, preview: generated, artwork: null, waveform,
  selection: { start_ms: 12000, end_ms: 42000 },
  files: [{ asset: master, role: "master", label: "Master recording", retired: false }],
  draft_data: null, draft_revision: 0,
  derivatives: [waveform, generated], jobs: [], integrity: [], metadata: null,
  review: { id: trackId, state: "approved" }, last_saved_at: version,
};
let managedReadFailure = false;
const writes = [];
let blocked = false;
let settle;
const fixture = await startAuthFixture({
  rawHandler(req, res, { url, service }) {
    const png = url.pathname === "/storage/v1/object/public/cover-art/" + track.cover_art_path;
    const waveformRequest = service && [derivedPath, stagedDerivedPath].some(p => url.pathname === "/storage/v1/object/authenticated/submission-derived/" + p);
    if (req.method !== "GET" || (!png && !waveformRequest)) return false;
    const bytes = png ? art : waveformBytes;
    res.writeHead(200, { "content-type": png ? "image/png" : "application/octet-stream", "content-length": bytes.length });
    res.end(bytes);
    return true;
  },
  restHandler(req, res, { url, session, service, body }) {
    const op = url.pathname.split("/").at(-1);
    const owner = session?.account.id === fixture.artist.id;
    const json = (payload, status = 200) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(payload));
      return true;
    };
    if (op === "auth_session_is_active") return json(Boolean(session));
    if (op === "tracks" && url.searchParams.get("artist_user_id")) {
      const owned = url.searchParams.get("artist_user_id") === "eq." + fixture.artist.id;
      const slug = url.searchParams.get("slug");
      const id = url.searchParams.get("id");
      const match = owned && (owner || service) && (!slug || slug === "eq." + track.slug) && (!id || id.includes(track.id));
      return json(String(req.headers.accept).includes("object") ? (match ? track : null) : (match ? [track] : []));
    }
    if (op === "catalog_publication_status" && owner) {
      return json({ [trackId]: { state: track.status === "pending_review" ? "submitted" : "draft", visible: false, blockers: [], licenseCount: 3 } });
    }
    if (op === "media_upload_find" && owner && body.p_track === trackId) return json(managedState ? mediaId : null);
    if (op === "media_edit_track_snapshot" && owner && body.p_track === trackId) {
      if (!managedState) return json({ status: "unlinked" });
      const saved = { master: managedState.source, waveform: managedState.waveform, preview: managedState.preview,
        artwork: managedState.artwork, selection: managedState.selection };
      return json({ status: "linked", submission_id: mediaId, revision: candidateRevision, track_status: track.status,
        review_pending: managedState.review?.state === "pending", managed: { master: true, preview: true, artwork: false }, saved, active: saved });
    }
    if (op === "consume_rate_limit" && service && body.p_subject === fixture.artist.id) {
      return json([{ allowed: true, remaining: 10, retry_after_seconds: 0, reset_at: version }]);
    }
    if (owner && body.p_submission === mediaId) {
      switch (op) {
        case "media_edit_saved_read":
          return json({ submission_id: mediaId, revision: candidateRevision, candidates: [candidate, artworkCandidate].filter(Boolean),
            clip: clipCandidate, published_owner_draft: publishedDraft, published_replacement_review: published ? "unavailable" : "supported" });
        case "media_edit_candidate_reserve": {
          mediaWrites.push({ op, body });
          if (reservation?.key === body.p_key) return json(reservation.result);
          const artwork = body.p_kind === "artwork";
          if ((artwork ? artworkCandidate : candidate) || body.p_revision !== candidateRevision) return json({ code: "40001" }, 409);
          const asset = artwork ? stagedArtwork : stagedMaster;
          const item = { asset: { ...asset, state: "reserved" }, stale: false, waveform: null, previews: [], jobs: [] };
          if (artwork) artworkCandidate = item;
          else candidate = item;
          reservation = { key: body.p_key, result: { asset_id: asset.id, revision: ++candidateRevision,
            expires_at: new Date(Date.now() + 60000).toISOString() } };
          if (simulateReserveLoss) { simulateReserveLoss = false; return json({ code: "PGRST002" }, 503); }
          return json(reservation.result);
        }
        case "media_edit_candidate_upload": {
          const artwork = body.p_asset === artworkCandidate?.asset.id;
          const item = artwork ? artworkCandidate : candidate;
          const asset = artwork ? stagedArtwork : stagedMaster;
          const fileBytes = artwork ? replacementArt.length : originalWav.length;
          if (body.p_asset !== item?.asset.id) return json({ code: "42501" }, 403);
          if (body.p_observe) {
            if (bytesUploaded !== fileBytes) return json({ code: "22023" }, 400);
            if (artwork) artworkCandidate = { ...item, asset };
            else candidate = { ...item, asset, waveform: stagedWaveform };
            candidateRevision++;
            return json({ asset_id: asset.id, state: "uploaded" });
          }
          return json({ asset_id: asset.id, bucket: artwork ? "submission-artwork" : "submission-source",
            path: `${fixture.artist.id}/${mediaId}/${asset.id}/original`, upsert: false,
            expires_at: reservation.result.expires_at, maximum_bytes: fileBytes });
        }
        case "media_edit_saved_preview": {
          mediaWrites.push({ op, body });
          if (body.p_master !== managedState.source.id || body.p_revision !== candidateRevision || body.p_end - body.p_start !== 30000) {
            return json({ code: "22023" }, 400);
          }
          clipCandidate = { asset: { ...savedClipAsset, state: "failed", start_ms: body.p_start, end_ms: body.p_end },
            master_id: master.id, stale: false, job: savedClipJob };
          return json({ asset_id: clipCandidate.asset.id, revision: ++candidateRevision });
        }
        case "media_edit_saved_retry":
          mediaWrites.push({ op, body });
          if (body.p_preview !== clipCandidate?.asset.id || body.p_job !== savedClipJob.id || body.p_revision !== candidateRevision || clipCandidate.stale) {
            return json({ code: "40001" }, 409);
          }
          clipCandidate = { ...clipCandidate, asset: { ...clipCandidate.asset, state: "ready" }, job: { ...savedClipJob, state: "succeeded" } };
          return json({ revision: ++candidateRevision });
        case "media_edit_saved_abandon":
          mediaWrites.push({ op, body });
          if (body.p_preview !== clipCandidate?.asset.id || body.p_revision !== candidateRevision) return json({ code: "40001" }, 409);
          clipCandidate = null;
          return json({ asset_id: body.p_preview, status: "abandoned", revision: ++candidateRevision });
        case "media_edit_saved_commit":
          mediaWrites.push({ op, body });
          if (body.p_mode !== "draft" || body.p_revision !== candidateRevision) return json({ code: "40001" }, 409);
          if (body.p_preview) {
            if (body.p_preview !== clipCandidate?.asset.id || body.p_master !== managedState.source.id ||
              body.p_waveform !== managedState.waveform.id || clipCandidate.stale || clipCandidate.asset.state !== "ready" || body.p_artwork !== null) {
              return json({ code: "22023" }, 400);
            }
            const clip = clipCandidate.asset;
            managedState = { ...managedState, preview: clip, selection: { start_ms: clip.start_ms, end_ms: clip.end_ms },
              derivatives: [managedState.waveform, clip] };
            clipCandidate = null;
          } else {
            if (body.p_artwork !== artworkCandidate?.asset.id || body.p_master !== null || body.p_waveform !== null ||
              artworkCandidate.asset.state !== "ready") return json({ code: "22023" }, 400);
            managedState = { ...managedState, artwork: artworkCandidate.asset };
            artworkCandidate = null;
          }
          return json({ track_id: trackId, revision: ++candidateRevision, mode: "draft" });
        case "media_edit_candidate_preview":
          mediaWrites.push({ op, body });
          if (body.p_asset !== candidate?.asset.id || body.p_revision !== candidateRevision || body.p_end - body.p_start !== 30000) {
            return json({ code: "22023" }, 400);
          }
          candidate.previews = [{ ...stagedClip, start_ms: body.p_start, end_ms: body.p_end, state: "failed" }];
          candidate.jobs = [stagedJob];
          return json({ asset_id: stagedClip.id, revision: ++candidateRevision });
        case "media_edit_candidate_retry":
          mediaWrites.push({ op, body });
          if (body.p_job !== stagedJob.id || body.p_asset !== candidate?.asset.id || body.p_revision !== candidateRevision) {
            return json({ code: "22023" }, 400);
          }
          candidate.previews = candidate.previews.map(clip => ({ ...clip, state: "ready" }));
          candidate.jobs = [{ ...stagedJob, state: "succeeded" }];
          return json({ revision: ++candidateRevision });
        case "media_edit_candidate_commit":
          mediaWrites.push({ op, body });
          if (!["draft", "review"].includes(body.p_mode) || body.p_master !== stagedMaster.id || body.p_waveform !== stagedWaveform.id ||
            body.p_preview !== stagedClip.id || body.p_artwork !== null || body.p_revision !== candidateRevision) return json({ code: "22023" }, 400);
          if (published) {
            if (body.p_mode === "review") return json({ code: "55000", message: "PUBLISHED_REPLACEMENT_REVIEW_UNAVAILABLE" }, 409);
            const mediaPackage = { master: body.p_master, waveform: body.p_waveform, preview: body.p_preview,
              artwork: body.p_artwork, start_ms: candidate.previews[0].start_ms, end_ms: candidate.previews[0].end_ms };
            publishedDraft = { ...mediaPackage, stale: false };
            return json({ track_id: trackId, revision: ++candidateRevision, mode: "draft",
              disposition: "published_owner_draft", package: mediaPackage });
          }
          managedState = { ...managedState, source: candidate.asset, waveform: candidate.waveform, preview: candidate.previews[0],
            selection: { start_ms: candidate.previews[0].start_ms, end_ms: candidate.previews[0].end_ms },
            files: [{ asset: candidate.asset, role: "master", retired: false }], derivatives: [candidate.waveform, ...candidate.previews] };
          candidate = null;
          if (body.p_mode === "review") {
            managedState = { ...managedState, review: { id: trackId, state: "pending" } };
            track.status = "pending_review";
          }
          return json({ track_id: trackId, revision: ++candidateRevision, mode: body.p_mode,
            ...(body.p_mode === "review" ? { review_id: trackId } : {}) });
      }
    }
    if (op === "media_submission_status" && owner) return json({ reads: true, drafts: true, uploads: true, processing: true });
    if (op === "media_upload_read" && owner && body.p_submission === mediaId) {
      return managedReadFailure ? json({ code: "08006", message: "Synthetic read unavailable" }, 503) : json(managedState);
    }
    if (op === "media_upload_can_play" && owner && body.p_submission === mediaId && [waveform.id, stagedWaveform.id].includes(body.p_asset)) return json(true);
    if (op === "media_upload_playback_authorized" && service && body.p_actor === fixture.artist.id &&
      body.p_submission === mediaId && [waveform.id, stagedWaveform.id].includes(body.p_asset)) {
      return json({ asset_id: body.p_asset, bucket: "submission-derived", path: body.p_asset === waveform.id ? derivedPath : stagedDerivedPath,
        sha256: createHash("sha256").update(waveformBytes).digest("hex"),
        bytes: waveformBytes.length, kind: "waveform", version: "synthetic-version" });
    }
    if (op === "license_types" && service) return json(licenses);
    if (op === "update_artist_track_atomic" && service && body.p_actor_id === fixture.artist.id && body.p_track_id === trackId) {
      writes.push(body);
      const finish = () => {
        if (blocked) return json({ code: "P0001", message: "Track is in active catalog review. Resolve the review before editing." }, 400);
        const options = body.p_options.map(option => ({
          ...option, id: option.license_type_id, license_types: licenses.find(item => item.id === option.license_type_id),
        }));
        Object.assign(track, body.p_values, { updated_at: new Date().toISOString(), track_license_options: options });
        track.rights_holders = body.p_rights.map((holder, i) => ({ ...holder, id: `synthetic-holder-${i}` }));
        return json(null);
      };
      if (settle) return Promise.resolve(settle).then(finish);
      return finish();
    }
    return false;
  },
});
const other = fixture.seed("other-artist@fixture.invalid", "artist", { complete: true });
Object.assign(fixture.profiles.get(fixture.artist.id), { onboarding_step: "complete", onboarding_completed_at: version, updated_at: version });
Object.assign(track, {
  artist_user_id: fixture.artist.id,
  cover_art_path: `${fixture.artist.id}/${trackId}/cover.png`,
  audio_file_path: `${fixture.artist.id}/${trackId}/private.wav`,
  preview_file_path: `${fixture.artist.id}/${trackId}/preview.mp3`,
  waveform_path: `${fixture.artist.id}/${trackId}/waveform.json`,
});
const env = {
  ...Object.fromEntries(["PATH", "HOME", "TMPDIR"].filter(key => process.env[key]).map(key => [key, process.env[key]])),
  NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_APP_URL: origin,
  NEXT_PUBLIC_SUPABASE_URL: fixture.url, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey, SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  SYNC_EXCHANGE_PAYMENT_MODE: "disabled", SYNC_EXCHANGE_DEMO_MODE: "false", TSE_BUILD_DEPLOYMENT_TARGET: "local",
};
const next = "node_modules/next/dist/bin/next";
const errors = [];
let app, browser, log, checks = 0;
const check = async (label, run) => { await run(); checks++; console.log("PASS " + label); };
async function signIn(page, account) {
  await page.context().clearCookies();
  await page.goto(origin + "/login");
  await page.locator("[name=email]").fill(account.email);
  await page.locator("[name=password]").fill(account.password);
  await page.getByTestId("login-submit").click();
  await page.waitForURL(url => url.pathname !== "/login");
}

try {
  log = await open(path.join(output, "build.log"), "w");
  const build = spawn(process.execPath, [next, "build"], { env, stdio: ["ignore", log.fd, log.fd] });
  assert.equal(await new Promise((resolve, reject) => { build.on("exit", resolve); build.on("error", reject); }), 0, "Production build failed");
  await log.close();
  log = await open(path.join(output, "server.log"), "w");
  app = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)], { env, stdio: ["ignore", log.fd, log.fd] });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch(origin + "/login").then(response => response.ok, () => false)) break;
    assert.notEqual(attempt, 99, "Loopback application did not start");
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  browser = await chromium.launch({ headless: true, channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, hasTouch: true, colorScheme: "light" });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === origin || url.origin === fixture.url && url.pathname.startsWith("/storage/v1/object/public/cover-art/")
      ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await signIn(page, fixture.artist);
  await check("Capture desktop and mobile with the same populated track in both themes", async () => {
    for (const [width, height] of [[1440, 1000], [390, 844]]) {
      await page.setViewportSize({ width, height });
      for (const scheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(origin + edit);
        await expect(page.getByTestId("track-title-input")).toHaveValue(track.title);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(output, `editor-${width}-${scheme}.png`) });
        const audio = page.getByRole("region", { name: "Audio & Artwork", exact: true });
        await expect(audio.getByRole("img", { name: "Full recording waveform" })).toBeVisible();
        const picture = audio.getByRole("img", { name: "Current track artwork" });
        await picture.scrollIntoViewIfNeeded();
        await expect.poll(() => picture.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
        await audio.screenshot({ path: path.join(output, `audio-artwork-${width}-${scheme}.png`) });
        if (width === 1440 && scheme === "light") {
          await page.screenshot({ path: path.join(output, "editor-desktop-full.png"), fullPage: true });
        }
      }
    }
  });

  const actions = page.getByRole("group", { name: "Track editing actions" });
  const save = actions.getByRole("button", { name: "Save draft", exact: true });
  const submit = actions.getByRole("button", { name: "Submit for review", exact: true });
  const title = page.getByTestId("track-title-input");
  const assets = page.getByRole("region", { name: "Audio & Artwork" });
  const rights = page.getByRole("region", { name: "Rights Holders & Splits" });
  const price = page.getByRole("region", { name: "License Pricing" });
  const assetInput = page.getByTestId("track-audio-input");

  await check("Track Detail opens Edit Track with connected fields and responsive section targets", async () => {
    await page.goto(origin + detail);
    await page.getByRole("link", { name: "Edit track", exact: true }).click();
    await expect(page).toHaveURL(origin + edit);
    await expect(page.getByRole("heading", { name: "Edit Track", exact: true })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Edit Track sections" });
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [label, id] of [["Track Details", "track-details"], ["Audio & Artwork", "track-assets"],
        ["Rights Holders & Splits", "track-rights"], ["License Pricing", "track-pricing"]]) {
        await expect(nav.getByRole("link", { name: label, exact: true })).toHaveAttribute("href", "#" + id);
        await expect(page.getByRole("region", { name: label, exact: true })).toBeVisible();
      }
      const layout = await page.getByTestId("track-submit-form").evaluate(form => {
        const width = document.documentElement.clientWidth;
        const boxes = [...form.querySelectorAll("nav a, input:not([type=hidden]), textarea, button[type=submit]")];
        return {
          overflow: document.documentElement.scrollWidth > width,
          clipped: boxes.filter(el => {
            const rect = el.getBoundingClientRect();
            return rect.left < -1 || rect.right > width + 1;
          }).map(el => el.id || el.textContent),
        };
      });
      assert.deepEqual(layout, { overflow: false, clipped: [] }, `Edit Track at ${width}px`);
    }
    await expect(title).toHaveValue("Synthetic Midnight Drive");
    await expect(page.getByLabel("Tempo (BPM)")).toHaveValue("112");
    await expect(page.getByLabel("Instrumental", { exact: true })).toBeChecked();
    await expect(page.getByLabel("Contains vocals")).not.toBeChecked();
    await expect(rights.getByLabel("Name").first()).toHaveValue("Synthetic Writer");
    await expect(price.getByLabel("Digital campaign (USD)")).toHaveValue("1500");
    await expect(assets.getByRole("link", { name: "Manage private audio" })).toHaveAttribute("href", "/artist/uploads?draft=" + mediaId);
    await expect(actions.getByRole("status")).toHaveText("No unsaved changes");
    await expect(page.getByRole("group", { name: "Finish editing" }).getByRole("button", { name: "Save draft" })).toBeVisible();
    await nav.getByRole("link", { name: "Audio & Artwork" }).press("Enter");
    await expect(page).toHaveURL(origin + edit + "#track-assets");
    await expect(assets).toBeFocused();
    const help = assets.getByRole("button", { name: "About private master recording" });
    await page.setViewportSize({ width: 390, height: 844 });
    await help.tap();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toContainText("full sound recording");
    await expect(tooltip).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: path.join(output, "editor-mobile-asset-help.png") });
    await page.keyboard.press("Escape");
    await expect(tooltip).not.toBeVisible();
  });

  await check("Managed owner waveform, playback and preview timing use the working master", async () => {
    await page.goto(origin + edit + "#track-assets");
    const player = page.getByRole("region", { name: "Full recording and preview selection" });
    await expect(player.getByRole("img", { name: "Full recording waveform" })).toBeVisible();
    await expect(assets.getByText("Last audio review approved")).toBeVisible();
    await expect(assets.getByText("Last saved working preview region", { exact: true })).toBeVisible();
    for (const time of ["0:12.000", "0:42.000", "0:30.000"]) await expect(assets.getByText(time, { exact: true })).toBeVisible();
    await expect(player.getByRole("button", { name: "Play working region", exact: true })).toBeVisible();
    await expect(player.getByRole("button", { name: "Play generated clip", exact: true })).toBeVisible();
    await expect(player.locator("[data-preview-handle], [title*='Drag to move']")).toHaveCount(0);
    await expect(player.getByRole("slider", { name: "Preview region start" })).toHaveAttribute("aria-disabled", "true");
    const savedPreview = assets.getByRole("link", { name: "Open saved Buyer Preview", exact: true });
    await expect(savedPreview).toHaveAttribute("href", detail + "/preview");
    await expect(assets.getByRole("link", { name: "Manage artwork", exact: true })).toHaveAttribute("href", "/artist/uploads?draft=" + mediaId);
    await expect(assets.locator("input[type=file]")).toHaveCount(2);
    await expect(assets.getByLabel("Stage replacement master")).toBeVisible();

    let signs = 0;
    await page.route("**/api/media/" + mediaId + "/" + master.id + "/original", route => {
      signs++;
      assert.equal(route.request().method(), "POST");
      return route.fulfill({ json: { assetId: master.id, url: syntheticOriginalUrl, expiresAt: Date.now() + 55000 } });
    });
    await page.route(syntheticOriginalUrl, route => {
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
      const headers = { "content-type": "audio/wav", "access-control-allow-origin": origin, "accept-ranges": "bytes" };
      if (!range) return route.fulfill({ body: originalWav, headers });
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), originalWav.length - 1) : originalWav.length - 1;
      return route.fulfill({ status: 206, body: originalWav.subarray(start, end + 1),
        headers: { ...headers, "content-range": `bytes ${start}-${end}/${originalWav.length}` } });
    });
    const play = player.getByRole("button", { name: "Play Full Track" });
    await play.focus();
    assert.equal(signs, 0);
    await play.press("Enter");
    await expect(player.getByRole("button", { name: "Pause Full Track" })).toBeVisible();
    await expect.poll(() => player.locator("audio").evaluate(audio => audio.currentTime)).toBeGreaterThan(0.1);
    await player.getByRole("button", { name: "Pause Full Track" }).click();
    const scrubber = player.getByRole("slider", { name: "Recording playback position" });
    await expect.poll(() => player.locator("audio").evaluate(audio => audio.seekable.length)).toBeGreaterThan(0);
    await scrubber.press("Home");
    await expect(scrubber).toHaveAttribute("aria-valuenow", "0");
    await scrubber.press("Shift+ArrowRight");
    await expect(scrubber).toHaveAttribute("aria-valuenow", "10");
    assert.equal(signs, 1);

    await player.getByRole("button", { name: "Play working region", exact: true }).press("Enter");
    const pauseRegion = player.getByRole("button", { name: "Pause working region", exact: true });
    await expect(pauseRegion).toBeVisible();
    await expect.poll(() => player.locator("audio").evaluate(audio => audio.currentTime)).toBeGreaterThanOrEqual(12);
    await expect(player.locator("audio")).toHaveAttribute("src", syntheticOriginalUrl);
    await pauseRegion.press("Enter");

    const generatedUrl = origin + "/api/media/" + mediaId + "/" + generated.id;
    let generatedRequests = 0;
    await page.route(generatedUrl, route => {
      generatedRequests++;
      return route.fulfill({ body: originalWav, contentType: "audio/wav" });
    });
    await player.getByRole("button", { name: "Play generated clip", exact: true }).press("Enter");
    const pauseGenerated = player.getByRole("button", { name: "Pause generated clip", exact: true });
    await expect(pauseGenerated).toBeVisible();
    await expect.poll(() => generatedRequests).toBeGreaterThan(0);
    await expect(player.locator("audio")).toHaveAttribute("src", new URL(generatedUrl).pathname);
    await expect.poll(() => player.locator("audio").evaluate(audio => audio.currentTime)).toBeGreaterThan(0.1);
    assert.equal(signs, 1);
    await pauseGenerated.press("Enter");

    await savedPreview.press("Enter");
    await expect(page).toHaveURL(origin + detail + "/preview");
    await expect(page.getByTestId("artist-track-buyer-preview")).toBeVisible();
    await page.unroute(generatedUrl);
  });

  await check("A replacement in progress, mismatched waveform, review lock and read failure stay distinct", async () => {
    const original = managedState;
    const replacement = { ...master, id: "40499999-9999-4999-8999-999999999999", state: "reserved" };
    managedState = { ...original, source: null, files: [{ ...original.files[0], asset: replacement }] };
    await page.goto(origin + edit);
    await expect(assets.getByText("Upload incomplete")).toBeVisible();
    await expect(assets.getByText(/Saved master retained:/)).toBeVisible();
    await expect(assets.getByRole("img", { name: "Full recording waveform" })).toHaveCount(0);

    managedState = { ...original, waveform: { ...waveform, source_id: replacement.id }, review: { id: trackId, state: "pending" } };
    await page.reload();
    await expect(assets.getByText("Audio review pending")).toBeVisible();
    await expect(assets.getByText("Replacement and preview changes are locked during audio review.")).toBeVisible();
    await expect(assets.getByRole("region", { name: "Full recording and preview selection" })).toHaveCount(0);

    managedReadFailure = true;
    await page.reload();
    await expect(assets.getByText(/Managed audio status is unavailable/)).toBeVisible();
    await expect(assets.getByRole("link", { name: "Manage private audio" })).toBeVisible();
    await expect(assets.locator("input[type=file]")).toHaveCount(0);
    managedReadFailure = false;
    managedState = { ...original, selection: { start_ms: null, end_ms: null } };
    await page.reload();
    await expect(assets.getByRole("img", { name: "Full recording waveform" })).toBeVisible();
    await expect(assets.getByText("Last saved working preview region", { exact: true })).toHaveCount(0);
    managedState = original;
  });

  await check("Legacy artwork previews the selection beside the saved image and clears without a write", async () => {
    const managed = managedState;
    managedState = null;
    await page.goto(origin + edit + "?fixture=legacy#track-assets");
    await expect(assets.getByText(/no managed waveform/i)).toBeVisible();
    await expect(assets.getByText("Replace master", { exact: true })).toBeVisible();
    await expect(assets.getByRole("link", { name: "Manage private audio" })).toHaveCount(0);
    const picture = assets.getByRole("img", { name: "Current track artwork" });
    await picture.scrollIntoViewIfNeeded();
    await expect.poll(() => picture.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    const input = page.getByTestId("track-cover-art-input");
    await input.setInputFiles({ name: "replacement.png", mimeType: "image/png", buffer: art });
    await expect(assets.getByRole("img", { name: "Selected artwork · not saved" })).toBeVisible();
    await expect(picture).toBeVisible();
    await expect(actions.getByRole("status")).toHaveText("Unsaved changes");
    const clear = assets.getByRole("button", { name: "Clear selection", exact: true });
    await clear.press("Enter");
    await expect(input).toBeFocused();
    await expect(assets.getByRole("img", { name: "Selected artwork · not saved" })).toHaveCount(0);
    await expect(actions.getByRole("status")).toHaveText("No unsaved changes");
    assert.equal(writes.length, 0);
    managedState = managed;
  });

  await check("Managed replacement opens the existing authorized audio workspace without starting an upload", async () => {
    await page.goto(origin + edit);
    await assets.getByRole("link", { name: "Manage private audio", exact: true }).click();
    await expect(page).toHaveURL(origin + "/artist/uploads?draft=" + mediaId);
    await expect(page.getByRole("heading", { name: "Submit Music", exact: true })).toBeVisible();
    const workspacePlayer = page.getByRole("region", { name: "Full recording and preview selection" });
    await expect(workspacePlayer.getByRole("button", { name: "Play Public Preview", exact: true })).toBeVisible();
    await expect(workspacePlayer.getByRole("button", { name: "Listen to Public Preview", exact: true })).toBeVisible();
    await expect(workspacePlayer.locator("[data-preview-handle][title='Drag to move Public Preview']")).toHaveCount(2);
    await expect(workspacePlayer.getByRole("slider", { name: "Preview region start" })).toHaveAttribute("tabindex", "0");
    assert.equal(fixture.calls.some(call => call.path === "/rest/v1/rpc/media_upload_reserve"), false);
  });

  await check("Required metadata, split totals and invalid files focus the first problem without writing", async () => {
    await page.goto(origin + edit);
    await title.fill("");
    await save.click();
    await expect(title).toBeFocused();
    await expect(title).toHaveAttribute("aria-invalid", "true");
    await expect(title).toHaveAccessibleDescription(/Track title is required/);
    await expect(actions.getByRole("status")).toHaveText("Unsaved changes");
    await title.fill(track.title);

    await rights.getByLabel("Ownership (%)").first().fill("70");
    await save.click();
    await expect(rights.getByText("110% of 100%")).toBeVisible();
    await expect(rights.locator("[data-editor-invalid]")).toBeFocused();
    await rights.getByLabel("Ownership (%)").first().fill("60");

    const managed = managedState;
    managedState = null;
    await page.reload();
    await assetInput.setInputFiles({ name: "not-a-recording.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic") });
    await expect(assets.getByText("Selection needs attention: not-a-recording.txt")).toBeVisible();
    await expect(assets.getByText("File saved", { exact: true })).toHaveCount(4);
    await save.click();
    await expect(assetInput).toBeFocused();
    await expect(assetInput).toHaveAttribute("aria-invalid", "true");
    await expect(assetInput).toHaveAccessibleDescription(/Full audio must use one of/);
    assert.equal(writes.length, 0);
    assert.equal(fixture.calls.some(call => call.path.includes("/storage/v1/object/upload")), false);
    await assetInput.setInputFiles([]);
    await expect(assets.getByText(/Selected for next save|Selection needs attention/)).toHaveCount(0);
    managedState = managed;
  });

  await check("Unsaved navigation can be cancelled and failed saves preserve edited controls", async () => {
    await page.goto(origin + edit);
    const description = page.getByLabel("Description");
    const change = "Edited in the isolated browser. This must stay on screen when a save fails.";
    await description.fill(change);
    const back = page.getByRole("link", { name: "Back to track details" });
    const warning = page.waitForEvent("dialog", { predicate: dialog => dialog.type() === "confirm" });
    const leaving = back.click();
    const dialog = await warning;
    assert.match(dialog.message(), /discard your unsaved changes/);
    await dialog.dismiss();
    await leaving;
    await expect(page).toHaveURL(origin + edit);
    await expect(description).toHaveValue(change);

    blocked = true;
    let release;
    settle = new Promise(resolve => { release = resolve; });
    try {
      await save.click();
      await expect(actions.getByRole("status")).toHaveText("Saving draft…");
      await expect(page.getByRole("group", { name: "Finish editing" }).getByRole("button", { name: "Saving…" })).toBeDisabled();
      await expect.poll(() => writes.length).toBe(1);
    } finally {
      release();
      settle = undefined;
    }
    const feedback = page.getByRole("alert").filter({ hasText: /Resolve the review before editing/ });
    await expect(feedback).toBeFocused();
    await expect(description).toHaveValue(change);
    await expect(actions.getByRole("status")).toHaveText("Unsaved changes");
    assert.notEqual(track.description, change);
    assert.equal(writes[0].p_expected_updated_at, version);
    blocked = false;

    await rights.getByRole("button", { name: "Add rights holder" }).click();
    await expect(rights.getByRole("group", { name: "Rights holder 3" })).toBeVisible();
    await rights.getByRole("button", { name: "Remove rights holder 3" }).click();
    await expect(rights.getByRole("group", { name: "Rights holder 3" })).toHaveCount(0);
    await rights.getByRole("button", { name: "Add rights holder" }).click();
    const newHolder = rights.getByRole("group", { name: "Rights holder 3" });
    await newHolder.getByLabel("Name").fill("Synthetic Co-writer");
    await newHolder.getByLabel("Email").fill("co-writer@fixture.invalid");
    await newHolder.getByLabel("Ownership (%)").fill("10");
    const holder = rights.getByRole("group", { name: "Rights holder 2" });
    await holder.getByLabel("Ownership (%)").fill("30");
    await holder.getByRole("combobox", { name: /Role/ }).press("Enter");
    await page.getByRole("option", { name: "Producer", exact: true }).click();
    await price.getByLabel("Digital campaign (USD)").fill("1750");

    await page.getByRole("group", { name: "Finish editing" }).getByRole("button", { name: "Save draft" }).click();
    await expect(page).toHaveURL(origin + detail);
    assert.equal(track.description, change);
    assert.equal(track.status, "draft");
    assert.equal(track.track_license_options[0].price_cents, 175000);
    assert.equal(track.rights_holders[1].role_type, "producer");
    assert.equal(track.rights_holders[2].name, "Synthetic Co-writer");
    assert.equal(track.rights_holders[2].ownership_percent, 10);
    await page.goto(origin + edit);
    await expect(description).toHaveValue(change);
    await expect(price.getByLabel("Digital campaign (USD)")).toHaveValue("1750");
    await expect(holder.getByRole("combobox", { name: /Role/ })).toHaveText("Producer");
    await expect(newHolder.getByLabel("Name")).toHaveValue("Synthetic Co-writer");
    await expect(actions.getByRole("status")).toHaveText("No unsaved changes");
  });

  async function mockTus(file, tusOrigin, tusLocation, bucket, assetId) {
    bytesUploaded = 0;
    const cors = {
      "access-control-allow-origin": origin, "access-control-allow-methods": "POST, PATCH, HEAD, OPTIONS",
      "access-control-allow-headers": "authorization,tus-resumable,x-upsert,upload-length,upload-metadata,upload-offset,content-type",
      "access-control-expose-headers": "location,upload-offset,upload-length",
    };
    const tusRoute = url => url.href === tusOrigin || url.href === tusLocation;
    await page.route(tusRoute, route => {
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      assert.match(request.headers().authorization, /^Bearer /);
      assert.equal(request.headers()["x-upsert"], "false");
      if (request.method() === "POST") {
        assert.equal(request.url(), tusOrigin);
        assert.equal(Number(request.headers()["upload-length"]), file.length);
        const metadata = Object.fromEntries(request.headers()["upload-metadata"].split(",").map(entry => {
          const [key, encoded] = entry.split(" ");
          return [key, Buffer.from(encoded, "base64").toString()];
        }));
        assert.equal(metadata.bucketName, bucket);
        assert.equal(metadata.objectName, `${fixture.artist.id}/${mediaId}/${assetId}/original`);
        assert.equal(metadata.cacheControl, "0");
        return route.fulfill({ status: 201, headers: { ...cors, location: tusLocation } });
      }
      if (request.method() === "PATCH") {
        assert.equal(request.url(), tusLocation);
        assert.equal(Number(request.headers()["upload-offset"]), bytesUploaded);
        const data = request.postDataBuffer();
        assert.deepEqual(data, file.subarray(bytesUploaded, bytesUploaded + data.length));
        bytesUploaded += data.length;
        return route.fulfill({ status: 204, headers: { ...cors, "upload-offset": String(bytesUploaded) } });
      }
      assert.equal(request.method(), "HEAD");
      return route.fulfill({ status: 200, headers: { ...cors,
        "upload-offset": String(bytesUploaded), "upload-length": String(file.length) } });
    });
    return tusRoute;
  }

  await check("Stages and retries a private replacement then saves only its exact ready draft package", async () => {
    const mediaBefore = managedState;
    const writesBefore = writes.length;
    const draftBefore = track.description;
    const tusOrigin = fixture.url + "/storage/v1/upload/resumable";
    const tusLocation = tusOrigin + "/replacement";
    const stagedSigningUrl = origin + "/api/media/" + mediaId + "/" + stagedMaster.id + "/original";
    const stagedOriginalUrl = "https://private-media.fixture.invalid/staged.wav";
    let stagedSigningCalls = 0;
    await page.route(stagedSigningUrl, route => {
      assert.equal(route.request().method(), "POST");
      stagedSigningCalls++;
      return route.fulfill({ json: { assetId: stagedMaster.id, url: stagedOriginalUrl, expiresAt: Date.now() + 55000 } });
    });
    await page.route(stagedOriginalUrl, route => route.fulfill({ body: originalWav, contentType: "audio/wav",
      headers: { "access-control-allow-origin": origin } }));
    const tusRoute = await mockTus(originalWav, tusOrigin, tusLocation, "submission-source", stagedMaster.id);
    try {
      await page.goto(origin + edit + "?fixture=stage");
      const staged = page.getByRole("region", { name: "Staged media", exact: true });
      const description = page.getByLabel("Description");
      const unsaved = "Unsaved details must survive the separate staged media draft save.";
      await description.fill(unsaved);
      simulateReserveLoss = true;
      await staged.getByLabel("Stage replacement master").setInputFiles({ name: stagedMaster.filename, mimeType: "audio/wav", buffer: originalWav });
      const confirm = staged.getByRole("button", { name: "Retry last request" });
      await expect(confirm).toBeEnabled();
      await expect(save).toBeDisabled();
      await confirm.click();
      await expect(staged.getByRole("img", { name: "Full recording waveform" })).toBeVisible();
      assert.equal(bytesUploaded, originalWav.length);
      assert.equal(mediaWrites[0].body.p_key, mediaWrites[1].body.p_key);
      assert.equal(mediaWrites[0].body.p_revision, mediaWrites[1].body.p_revision);
      await expect(assets.getByText(/Working master: Synthetic Midnight Drive master/)).toBeVisible();
      assert.equal(managedState.source.id, master.id);

      const region = staged.getByRole("slider", { name: "Preview region start", exact: true });
      await region.press("Shift+ArrowRight");
      await expect(staged.getByText(/Selected region · 0:01.000 to 0:31.000/)).toBeVisible();
      const audition = staged.getByRole("button", { name: "Play staged region", exact: true });
      await audition.focus();
      assert.equal(stagedSigningCalls, 0);
      await audition.press("Enter");
      const pause = staged.getByRole("button", { name: "Pause staged region", exact: true });
      await expect(pause).toBeVisible();
      await expect.poll(() => staged.locator("audio").evaluate(audio => audio.currentTime)).toBeGreaterThan(1);
      await expect(staged.locator("audio")).toHaveAttribute("src", stagedOriginalUrl);
      await pause.press("Enter");
      assert.equal(stagedSigningCalls, 1);

      const mediaSave = staged.getByRole("button", { name: "Save media draft", exact: true });
      await expect(mediaSave).toBeDisabled();
      await staged.getByRole("button", { name: "Generate preview", exact: true }).click();
      const previewRetry = staged.getByRole("button", { name: "Retry preview processing" });
      await expect(previewRetry).toBeEnabled();
      await previewRetry.click();
      await expect(staged.getByRole("button", { name: "Play generated clip" })).toBeVisible();
      await expect(mediaSave).toBeEnabled();
      await expect(submit).toBeEnabled();
      assert.equal(writes.length, writesBefore);
      assert.equal(track.description, draftBefore);
      for (const [width, height, scheme] of [[1440, 1000, "light"], [390, 844, "dark"]]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        await staged.evaluate(panel => panel.scrollIntoView({ block: "start" }));
        await page.screenshot({ path: path.join(output, `staged-media-ready-${width}-${scheme}.png`) });
        await mediaSave.evaluate(button => button.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(output, `staged-media-save-${width}-${scheme}.png`) });
        for (const locator of [staged, mediaSave]) {
          assert.ok(await locator.evaluate(element => {
            const { left, right } = element.getBoundingClientRect();
            return left >= 0 && right <= document.documentElement.clientWidth;
          }));
        }
      }
      await mediaSave.click();
      await expect(staged.getByText(/Media draft saved/)).toBeVisible();
      await expect(save).toBeEnabled();
      await expect(description).toHaveValue(unsaved);
      await expect(assets.getByText(/Working master: Staged midnight/)).toBeVisible();
      assert.equal(managedState.current_source.id, master.id);
      assert.equal(managedState.source.id, stagedMaster.id);
      assert.equal(writes.length, writesBefore);
      assert.equal(track.description, draftBefore);
      assert.equal(mediaWrites.filter(call => call.op === "media_edit_candidate_commit").length, 1);
      await description.fill(draftBefore);
    } finally {
      managedState = mediaBefore;
      candidate = null;
      await page.unroute(tusRoute);
      await page.unroute(stagedSigningUrl);
      await page.unroute(stagedOriginalUrl);
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
    }
  });

  async function captureStagedControl(control, label, viewports = [[1440, 1000, "light"], [390, 844, "dark"]]) {
    for (const [width, height, scheme] of viewports) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await control.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
      const bounds = await control.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0 && bounds.y + bounds.height <= height);
      await page.screenshot({ path: path.join(output, `${label}-${width}-${scheme}.png`) });
    }
  }

  await check("Saved-master clip stages, rejects stale state, retries its exact job and saves without changing the master", async () => {
    const before = managedState;
    const beforeWrites = writes.length;
    const firstMediaWrite = mediaWrites.length;
    const beforeDescription = track.description;
    const privateClipRoute = origin + "/api/media/" + mediaId + "/" + savedClipAsset.id;
    let privateClipRequests = 0;
    await page.route(privateClipRoute, route => {
      privateClipRequests++;
      return route.fulfill({ body: originalWav, contentType: "audio/wav" });
    });
    try {
      await page.setViewportSize({ width: 320, height: 844 });
      await page.goto(origin + edit + "?fixture=saved-clip#staged-media");
      const staged = page.getByRole("region", { name: "Staged media", exact: true });
      const choose = staged.getByRole("button", { name: "Choose new clip", exact: true });
      assert.ok((await choose.boundingBox()).height >= 44);
      await choose.tap();
      const region = staged.getByRole("slider", { name: "Preview region start", exact: true });
      const regenerate = staged.getByRole("button", { name: "Generate preview", exact: true });
      const retry = staged.getByRole("button", { name: "Retry clip processing", exact: true });
      const mediaSave = staged.getByRole("button", { name: "Save media draft", exact: true });
      await region.press("Shift+ArrowRight");
      await expect(staged.getByText(/Selected region · 0:13.000 to 0:43.000/)).toBeVisible();
      await regenerate.tap();
      await expect(retry).toBeEnabled();
      assert.equal(managedState.preview.id, generated.id);
      clipCandidate = { ...clipCandidate, stale: true };
      candidateRevision++;
      await staged.getByRole("button", { name: "Check staged status" }).tap();
      await expect(staged.getByText(/This staged clip is out of date/)).toBeVisible();
      await expect(mediaSave).toBeDisabled();
      await expect(retry).toHaveCount(0);
      await staged.getByRole("button", { name: "Discard staged clip", exact: true }).tap();
      await expect(staged.getByText("Staged clip discarded.")).toBeVisible();
      assert.equal(clipCandidate, null);
      assert.equal(mediaWrites.at(-1).body.p_preview, savedClipAsset.id);
      await regenerate.tap();
      await expect(retry).toBeEnabled();
      await retry.tap();
      await expect(staged.getByRole("button", { name: "Play generated clip", exact: true })).toBeEnabled();
      assert.equal(mediaWrites.at(-1).body.p_preview, savedClipAsset.id);
      assert.equal(mediaWrites.at(-1).body.p_job, savedClipJob.id);
      await staged.getByRole("button", { name: "Play generated clip", exact: true }).press("Enter");
      await expect.poll(() => privateClipRequests).toBeGreaterThan(0);
      await staged.getByRole("button", { name: "Pause generated clip", exact: true }).press("Enter");
      await expect(save).toBeEnabled();
      await expect(submit).toBeEnabled();
      {
        const description = page.getByLabel("Description");
        await description.fill("A clip-only draft leaves these details unsaved.");
        await captureStagedControl(staged.getByRole("slider", { name: "Preview region start" }), "saved-master-clip");
        await mediaSave.tap();
        await expect(staged.getByText(/Media draft saved/)).toBeVisible();
        await expect(description).toHaveValue("A clip-only draft leaves these details unsaved.");
        await description.fill(beforeDescription);
      }
      assert.equal(managedState.source.id, master.id);
      assert.equal(managedState.current_source.id, master.id);
      assert.equal(managedState.waveform.id, waveform.id);
      assert.equal(managedState.preview.id, savedClipAsset.id);
      assert.equal(writes.length, beforeWrites);
      assert.deepEqual(mediaWrites.slice(firstMediaWrite).map(call => call.op), ["media_edit_saved_preview", "media_edit_saved_abandon",
        "media_edit_saved_preview", "media_edit_saved_retry", "media_edit_saved_commit"]);
    } finally {
      managedState = before;
      clipCandidate = null;
      await page.unroute(privateClipRoute);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
    }
  });

  await check("Artwork-only uses a private upload, shows the local image and saves null audio references", async () => {
    const before = managedState;
    const beforeWrites = writes.length;
    const firstMediaWrite = mediaWrites.length;
    const tusOrigin = fixture.url + "/storage/v1/upload/resumable";
    const tusRoute = await mockTus(replacementArt, tusOrigin, tusOrigin + "/artwork", "submission-artwork", stagedArtwork.id);
    try {
      await page.setViewportSize({ width: 320, height: 844 });
      await page.goto(origin + edit + "?fixture=artwork#staged-media");
      const staged = page.getByRole("region", { name: "Staged media", exact: true });
      await staged.getByLabel("Stage replacement artwork").setInputFiles({
        buffer: replacementArt, name: stagedArtwork.filename, mimeType: "image/png",
      });
      const image = staged.getByRole("img", { name: "Staged cover artwork from this device" });
      await expect(image).toHaveAttribute("src", /^blob:/);
      await expect.poll(() => image.evaluate(element => element.naturalWidth)).toBe(320);
      const mediaSave = staged.getByRole("button", { name: "Save media draft", exact: true });
      await expect(mediaSave).toBeEnabled();
      assert.ok((await mediaSave.boundingBox()).height >= 44);
      assert.equal(bytesUploaded, replacementArt.length);
      assert.equal(managedState.artwork, before.artwork);
      assert.equal(managedState.preview.id, generated.id);
      await captureStagedControl(image, "artwork-only");
      await mediaSave.tap();
      await expect(staged.getByText(/Media draft saved/)).toBeVisible();
      await expect(assets.getByText(new RegExp(stagedArtwork.filename.replace(".", "\\.")))).toBeVisible();
      assert.equal(managedState.artwork.id, stagedArtwork.id);
      assert.equal(managedState.source.id, master.id);
      assert.equal(managedState.preview.id, generated.id);
      assert.equal(writes.length, beforeWrites);
      const [reserveCall, commitCall] = mediaWrites.slice(firstMediaWrite);
      assert.equal(reserveCall.body.p_kind, "artwork");
      assert.equal(commitCall.op, "media_edit_saved_commit");
      assert.deepEqual([commitCall.body.p_master, commitCall.body.p_waveform, commitCall.body.p_preview, commitCall.body.p_artwork],
        [null, null, null, stagedArtwork.id]);
    } finally {
      managedState = before;
      artworkCandidate = null;
      await page.unroute(tusRoute);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
    }
  });

  await check("Published replacement restores its private draft after refresh and leaves current audio and normal review alone", async () => {
    const before = managedState;
    const beforeStatus = track.status;
    const count = writes.length;
    const privateClip = { ...stagedClip, start_ms: 24000, end_ms: 54000 };
    published = true;
    track.status = "approved";
    candidate = { asset: stagedMaster, stale: false, waveform: stagedWaveform, previews: [privateClip], jobs: [] };
    try {
      await page.goto(origin + edit + "?fixture=published#staged-media");
      const staged = page.getByRole("region", { name: "Staged media", exact: true });
      await expect(staged.getByRole("link", { name: "contact THE SEC team" })).toHaveAttribute("href", "/account/support");
      await expect(staged.getByRole("button", { name: "Submit replacement for audio review" })).toHaveCount(0);
      const mediaSave = staged.getByRole("button", { name: "Save media draft", exact: true });
      await expect(mediaSave).toBeEnabled();
      await mediaSave.tap();
      const notice = staged.getByText("Draft saved. Your published audio is unchanged.", { exact: true });
      await expect(notice).toBeVisible();
      await expect(mediaSave).toBeDisabled();
      await page.reload();
      await expect(notice).toBeVisible();
      await expect(staged.getByText(/Selected region · 0:24.000 to 0:54.000/)).toBeVisible();
      await expect(staged.getByRole("button", { name: "Play generated clip", exact: true })).toBeVisible();
      await expect(mediaSave).toBeDisabled();
      await expect(save).toBeEnabled();
      await expect(submit).toBeEnabled();
      assert.equal(managedState, before);
      assert.equal(writes.length, count);
      assert.equal(mediaWrites.at(-1).body.p_mode, "draft");
      await captureStagedControl(notice, "published-private-draft");
    } finally {
      published = false;
      publishedDraft = null;
      track.status = beforeStatus;
      candidate = null;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
    }
  });

  await check("An eligible full replacement can enter audio review separately from ordinary track edits", async () => {
    const before = managedState;
    const beforeStatus = track.status;
    const beforeWrites = writes.length;
    candidate = { asset: stagedMaster, stale: false, waveform: stagedWaveform, previews: [stagedClip], jobs: [] };
    try {
      await page.setViewportSize({ width: 320, height: 844 });
      await page.goto(origin + edit + "?fixture=replacement-review#staged-media");
      const staged = page.getByRole("region", { name: "Staged media", exact: true });
      const review = staged.getByRole("button", { name: "Submit replacement for audio review", exact: true });
      await expect(review).toBeEnabled();
      const bounds = await review.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.height >= 44);
      await expect(submit).toBeEnabled();
      await review.press("Enter");
      await expect(staged.getByText("Replacement sent for audio review. Published audio has not changed.")).toBeVisible();
      await expect(assets.getByText("Audio review pending")).toBeVisible();
      assert.equal(mediaWrites.at(-1).body.p_mode, "review");
      assert.equal(managedState.current_source.id, before.current_source.id);
      assert.equal(writes.length, beforeWrites);
    } finally {
      managedState = before;
      track.status = beforeStatus;
      candidate = null;
      await page.setViewportSize({ width: 390, height: 844 });
    }
  });

  await check("Managed review actions explain a missing saved Buyer clip and hand off by keyboard", async () => {
    const savedClip = track.preview_file_path;
    const count = writes.length;
    track.preview_file_path = null;
    try {
      for (const [width, height, scheme] of [[1440, 1000, "light"], [390, 844, "dark"]]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        await page.goto(origin + edit);
        for (const group of [actions, page.getByRole("group", { name: "Finish editing" })]) {
          const review = group.getByRole("button", { name: "Submit for review", exact: true });
          const saveDraft = group.getByRole("button", { name: "Save draft", exact: true });
          const handoff = group.getByRole("link", { name: "Open audio workspace", exact: true });
          await expect(review).toBeDisabled();
          await expect(review).toHaveAccessibleDescription(/needs a saved Buyer clip/);
          await expect(saveDraft).toBeEnabled();
          await expect(handoff).toHaveAttribute("href", "/artist/uploads?draft=" + mediaId);
          await saveDraft.focus();
          await page.keyboard.press("Tab");
          await expect(handoff).toBeFocused();
          assert.ok(await handoff.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return rect.height >= 44 && rect.left >= 0 && rect.right <= document.documentElement.clientWidth;
          }));
        }
        await actions.screenshot({ path: path.join(output, `review-unavailable-${width}-${scheme}.png`) });
        assert.equal(writes.length, count);
      }
      await actions.getByRole("link", { name: "Open audio workspace", exact: true }).press("Enter");
      await expect(page).toHaveURL(origin + "/artist/uploads?draft=" + mediaId);
      assert.equal(writes.length, count);
    } finally {
      track.preview_file_path = savedClip;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: "light" });
    }
  });

  await check("Review needs a Buyer preview, preserves returned slug navigation and does not publish", async () => {
    const preview = track.preview_file_path;
    const managed = managedState;
    managedState = null;
    track.preview_file_path = null;
    await page.goto(origin + edit);
    await expect(assets.getByText("This track has no saved Buyer Preview.")).toBeVisible();
    await expect(submit).toBeEnabled();
    const count = writes.length;
    await submit.click();
    await expect(page.getByTestId("track-preview-input")).toBeFocused();
    assert.equal(writes.length, count);
    track.preview_file_path = preview;
    managedState = managed;
    await page.goto(origin + edit);
    const renamed = "Synthetic Midnight Drive Revised";
    await title.fill(renamed);
    await submit.click();
    await expect(page).toHaveURL(origin + "/artist/tracks/synthetic-midnight-drive-revised");
    assert.equal(track.status, "pending_review");
    assert.equal(writes.at(-1).p_values.status, "pending_review");
    await page.getByRole("link", { name: "Edit track", exact: true }).click();
    await expect(title).toHaveValue(renamed);
    await expect(actions.getByText("Saving a draft changes the track status to Draft.")).toBeVisible();
    await save.click();
    await expect(page).toHaveURL(origin + "/artist/tracks/synthetic-midnight-drive-revised");
    assert.equal(writes.at(-1).p_values.status, "draft");
  });

  await check("Submit Music remains the separate submission workspace", async () => {
    await page.goto(origin + "/artist/submit");
    await expect(page.getByRole("heading", { name: "Submit Music", exact: true })).toBeVisible();
    await expect(page.getByTestId("track-submit-form")).toHaveCount(0);
  });

  await check("An unrelated Artist, a Buyer and a signed-out visitor cannot open the owner editor", async () => {
    const revisedEdit = "/artist/tracks/synthetic-midnight-drive-revised/edit";
    const count = writes.length;
    await signIn(page, other);
    await page.goto(origin + revisedEdit);
    await expect(page.getByTestId("track-submit-form")).toHaveCount(0);
    assert.doesNotMatch(await page.locator("body").innerText(), /Synthetic Midnight Drive Revised/);
    await signIn(page, fixture.buyer);
    await page.goto(origin + revisedEdit);
    await page.waitForURL(url => !url.pathname.startsWith("/artist/"));
    await expect(page.getByTestId("track-submit-form")).toHaveCount(0);
    await context.clearCookies();
    await page.goto(origin + revisedEdit);
    await page.waitForURL(url => url.pathname === "/login");
    await expect(page.getByTestId("track-submit-form")).toHaveCount(0);
    assert.equal(writes.length, count);
  });

  assert.deepEqual(errors, []);
  console.log(`${checks} passed, 0 failed, 0 skipped`);
} finally {
  await browser?.close();
  if (app && app.exitCode === null) {
    const stopped = new Promise(resolve => app.once("exit", resolve));
    app.kill("SIGTERM");
    await stopped;
  }
  await log?.close().catch(() => {});
  await fixture.close();
}
