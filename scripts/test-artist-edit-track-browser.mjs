// Production Next with a loopback Auth/PostgREST fixture. No hosted writes or real media.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
const writes = [];
let blocked = false;
let settle;
const fixture = await startAuthFixture({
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
    if (op === "media_upload_find" && owner && body.p_track === trackId) return json(mediaId);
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
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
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

    await assetInput.setInputFiles({ name: "not-a-recording.txt", mimeType: "text/plain", buffer: Buffer.from("synthetic") });
    await expect(assets.getByText("Selected for next save: not-a-recording.txt")).toBeVisible();
    await expect(assets.getByText("File saved", { exact: true })).toHaveCount(4);
    await save.click();
    await expect(assetInput).toBeFocused();
    await expect(assetInput).toHaveAttribute("aria-invalid", "true");
    await expect(assetInput).toHaveAccessibleDescription(/Full audio must use one of/);
    assert.equal(writes.length, 0);
    assert.equal(fixture.calls.some(call => call.path.includes("/storage/v1/object/upload")), false);
    await assetInput.setInputFiles([]);
    await expect(assets.getByText(/Selected for next save/)).toHaveCount(0);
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

  await check("Review needs a Buyer preview, preserves returned slug navigation and does not publish", async () => {
    const preview = track.preview_file_path;
    track.preview_file_path = null;
    await page.goto(origin + edit);
    await expect(assets.getByText("Required for review")).toBeVisible();
    const count = writes.length;
    await submit.click();
    await expect(page.getByTestId("track-preview-input")).toBeFocused();
    assert.equal(writes.length, count);
    track.preview_file_path = preview;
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
