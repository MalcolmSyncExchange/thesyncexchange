// Renders the production build against a loopback provider with synthetic data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { startAuthFixture, anonKey, serviceKey } from "../tests/helpers/auth-provider-fixture.mjs";

const output = path.resolve(process.env.TSE_ARTIST_TEST_OUTPUT_DIR || "/private/tmp/tse-artist-workspace-browser");
await mkdir(output, { recursive: true });
const portProbe = net.createServer();
await new Promise(resolve => portProbe.listen(0, "127.0.0.1", resolve));
const port = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const origin = `http://127.0.0.1:${port}`;

const trackId = "70111111-1111-4111-8111-111111111111";
const orderId = "70222222-2222-4222-8222-222222222222";
const trackTitle = "Synthetic Night Drive · An Extended Instrumental Recording";
const own = { attributedToYou: true, owedMinor: "2400", pendingMinor: "0", heldMinor: "2400", paidMinor: "0", availableMinor: "0", refundAndLossMinor: "0", recoveryMinor: "0" };
const testOrder = {
  orderId, currency: "USD", createdAt: "2026-11-28T00:00:00Z", trackTitle, paidEvidence: true, managedSale: true,
  platformFeeMinor: "1000", grossMinor: "5000", processorFeeMinor: "175", netProceedsMinor: "4825",
  allocations: [own, { ...own, attributedToYou: false, legalName: "PRIVATE_OTHER_CONTRIBUTOR", owedMinor: "1600" }], payouts: [],
};
const license = {
  orderId, title: trackTitle, licenseName: "Digital synchronization", use: "Web campaign", territory: "Worldwide",
  amountCents: 5000, currency: "USD", createdAt: testOrder.createdAt, agreementNumber: "TEST-0001",
  lifecycle: { contractualState: "active", paymentState: "PAID", paymentHold: true, issuanceState: "issued", testOnly: true },
  buyerEmail: "PRIVATE_BUYER_CANARY",
};
const catalogTracks = Array.from({ length: 13 }, (_, index) => ({
  id: `70311111-1111-4111-8111-${String(index + 1).padStart(12, "0")}`,
  title: index === 0 ? trackTitle : `Synthetic Instrumental ${String(index + 1).padStart(2, "0")}`,
  slug: index === 0 ? "synthetic-night-drive" : `synthetic-instrumental-${index + 1}`,
  genre: "Ambient", subgenre: "Cinematic", status: "draft",
  created_at: testOrder.createdAt, updated_at: testOrder.createdAt,
}));
const submissionDraft = { id: trackId, title: "Synthetic Demo With a Longer Working Title", file_count: 1 };
const reviewedSubmission = { id: orderId, title: "Synthetic Submission Awaiting Review", file_count: 2, review_state: "pending" };
const deletedSubmission = { id: catalogTracks[0].id, title: "Synthetic Recoverable Draft" };
let catalogRead = false;
let submissionList = [];
let deletedList = [];
let accounting = "populated";
let licensing = "populated";
let trackRead = "empty";
let accountRightsRead = "populated";
const accountRights = {
  version: "2026-11-29T00:00:00.000Z",
  declarations: {
    masterRights: "owner", publishingRights: "shared", collaboratorStatus: "listed",
    collaborators: [{ name: "Private Account Collaborator", role: "songwriter" }],
  },
  defaultLicensingPreferences: "Private account preferences",
};
let payoutRead = "empty";
const payoutEmail = "synthetic-payout@fixture.invalid";
let savedProfile;
const presentation = { artist_name: "Synthetic Stage", bio: "A synthetic public bio for the workspace fixture.", location: "Phoenix", website: "" };
const fixture = await startAuthFixture({
  async restHandler(req, res, { url, session, service, body }) {
    const route = url.pathname.split("/").at(-1);
    const json = (value, status = 200) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
      return true;
    };
    if (route === "auth_session_is_active") return json(Boolean(session));
    if (route === "save_completed_artist_account" && service && body.p_actor === fixture.artist.id && body.p_scope === "profile") {
      savedProfile = body;
      Object.assign(presentation, { artist_name: body.p_public.artistName, bio: body.p_public.bio, location: body.p_public.location });
      return json(null);
    }
    if (!session || session.account.id !== fixture.artist.id) return false;
    if (route === "read_completed_artist_account_rights") {
      if (accountRightsRead === "failure") return json({ code: "08006", message: "ACCOUNT_PROVIDER_CANARY" }, 503);
      return json(accountRightsRead === "empty" ? {
        ...accountRights, declarations: null, defaultLicensingPreferences: null,
      } : accountRights);
    }
    if (route === "artist_profiles" && url.searchParams.get("user_id") === `eq.${fixture.artist.id}`) {
      const person = { ...presentation, id: fixture.artist.id, user_id: fixture.artist.id };
      return json(String(req.headers.accept).includes("object") ? person : [person]);
    }
    if (route === "tracks" && req.method === "GET" && url.searchParams.get("artist_user_id") === `eq.${fixture.artist.id}`) {
      if (catalogRead) {
        const ids = url.searchParams.get("id");
        return json(ids ? catalogTracks.filter(track => ids.includes(track.id)) : catalogTracks);
      }
      if (trackRead === "failure") return json({ code: "PGRST002", message: "TRACK_PROVIDER_DETAIL_CANARY", details: null, hint: null }, 503);
      if (trackRead === "empty") return json([]);
      return json([{ id: trackId, title: trackTitle, status: "draft", rights_holders: [{
        id: "70333333-3333-4333-8333-333333333333", name: "Synthetic Holder", role_type: "writer",
        ownership_percent: 60, email: "PRIVATE_HOLDER_CANARY",
      }] }]);
    }
    if (route === "catalog_publication_status" && catalogRead) {
      return json(Object.fromEntries(body.p_tracks.map(id => [id, {
        state: "draft", visible: false, blockers: [], licenseCount: 0,
      }])));
    }
    if (route === "rights_read" && body.p_track === trackId && body.p_admin === false) {
      return json({
        track_id: trackId, title: trackTitle, revision: 0, state: "draft", note: "",
        draft: null, submitted_version: null, approved_rights: null,
        documents: [], document_cursor: null, versions: [], decisions: [], history: [],
      });
    }
    if (route === "accounting_artist_earnings") {
      if (accounting === "failure") return json({ message: "Synthetic outage" }, 503);
      const orders = accounting === "empty" ? [] : [
        testOrder, { ...testOrder, orderId: trackId, currency: "EUR", allocations: [{ ...own, owedMinor: "0", heldMinor: "0" }] },
      ];
      return json({ orders, total: accounting === "limited" ? 51 : orders.length, page: body.p_page, size: body.p_size });
    }
    if (route === "license_records") {
      if (licensing === "failure") return json({ message: "Synthetic outage" }, 503);
      return json({ role: "artist", total: licensing === "empty" ? 0 : 21,
        items: licensing === "empty" || body.p_page > 2 ? [] : [license], page: body.p_page, size: body.p_size });
    }
    if (route === "get_own_artist_finance") {
      if (payoutRead === "failure") return json({ code: "57014", message: "PAYOUT_PROVIDER_DETAIL_CANARY", details: null, hint: null }, 500);
      return json(payoutRead === "empty" ? [] : [{ payout_email: payoutEmail }]);
    }
    return false;
  },
});
Object.assign(fixture.profiles.get(fixture.artist.id), {
  onboarding_step: "complete",
  onboarding_completed_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
});
const env = {
  ...Object.fromEntries(["PATH", "HOME", "TMPDIR"].filter(key => process.env[key]).map(key => [key, process.env[key]])),
  NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_APP_URL: origin,
  NEXT_PUBLIC_SUPABASE_URL: fixture.url, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey, SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  SYNC_EXCHANGE_PAYMENT_MODE: "disabled", SYNC_EXCHANGE_DEMO_MODE: "false", TSE_BUILD_DEPLOYMENT_TARGET: "local",
};
const heading = (page, name) => page.getByRole("heading", { level: 1, name, exact: true });
const next = "node_modules/next/dist/bin/next";
const overviewMetric = (section, label) => section.getByText(label, { exact: true }).locator("xpath=ancestor-or-self::dt[1]/following-sibling::dd[1]");
async function keyboardActivate(page, link) {
  await page.keyboard.press("Tab");
  await link.focus();
  await expect(link).toBeFocused();
  assert.ok(await link.evaluate(element => {
    const style = getComputedStyle(element);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2;
  }), "The focused retry link should have a visible outline");
  await page.keyboard.press("Enter");
}
const pageErrors = [];
let app, browser, log;
let checks = 0;
async function check(name, run) {
  await run();
  checks++;
  console.log("PASS " + name);
}

try {
  log = await open(path.join(output, "build.log"), "w");
  const build = spawn(process.execPath, [next, "build"], { env, stdio: ["ignore", log.fd, log.fd] });
  assert.equal(await new Promise((resolve, reject) => { build.on("exit", resolve); build.on("error", reject); }), 0, "Production build failed");
  await log.close();
  log = await open(path.join(output, "server.log"), "w");
  app = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)], { env, stdio: ["ignore", log.fd, log.fd] });
  let ready = false;
  for (let attempt = 0; attempt < 80 && !ready; attempt++) {
    ready = await fetch(origin + "/login").then(response => response.ok, () => false);
    if (!ready) await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.ok(ready, "Loopback application did not start");
  browser = await chromium.launch({ headless: true, channel: "chrome" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, hasTouch: true, colorScheme: "light" });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on("pageerror", error => pageErrors.push(error.message));
  const go = (route) => page.goto(origin + "/artist/" + route);
  await page.goto(origin + "/login");
  await page.locator("[name=email]").fill(fixture.artist.email);
  await page.locator("[name=password]").fill(fixture.artist.password);
  await page.getByTestId("login-submit").click();
  await page.waitForURL(/\/artist\/dashboard/);

  await check("Dashboard and Finances agree on personal USD 24 and genuine EUR zero", async () => {
    const preview = page.getByRole("region", { name: "Finances", exact: true });
    await expect(preview.getByText("USD 24.00").first()).toBeVisible();
    await expect(preview.getByText("EUR 0.00").first()).toBeVisible();
    assert.doesNotMatch(await page.content(), /PRIVATE_OTHER_CONTRIBUTOR/);
    await preview.getByRole("link", { name: "Open Finances" }).click();
    await expect(page.getByRole("region", { name: "Recorded earnings" }).getByText("USD 24.00").first()).toBeVisible();
    await page.goBack();
    await expect(preview).toBeVisible();
  });
  await check("Dashboard distinguishes empty, unavailable and over-limit accounting", async () => {
    for (const [state, message] of [["empty", "No recorded earnings"], ["failure", "Earnings temporarily unavailable"], ["limited", "All-transaction totals unavailable"]]) {
      accounting = state;
      await go("dashboard");
      await expect(page.getByText(message, { exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Open Finances" })).toBeVisible();
    }
    accounting = "populated";
  });
  await check("Rights Holders separates account declarations from the track review destination", async () => {
    trackRead = "populated";
    await go("rights-holders");
    await expect(page.getByText("Synthetic Holder")).toBeVisible();
    const trackReview = page.getByRole("link", { name: "Review rights for " + trackTitle });
    await expect(trackReview).toHaveAttribute("href", "/artist/rights?track=" + trackId);
    assert.doesNotMatch(await page.content(), /PRIVATE_HOLDER_CANARY/);
    const accountLink = page.getByRole("link", { name: "Edit Account Declarations", exact: true });
    await expect(accountLink).toHaveAttribute("href", "#account-declarations");
    await accountLink.click();
    await expect(page).toHaveURL(origin + "/artist/rights-holders#account-declarations");
    const account = page.getByRole("region", { name: "Account Declarations" });
    await expect(account.locator("[name=masterRights]")).toHaveValue("owner");
    await expect(account.locator("[name=defaultLicensingPreferences]")).toHaveValue("Private account preferences");
    await expect(account.getByRole("button", { name: "Save account declarations" })).toBeVisible();

    await trackReview.click();
    await expect(page).toHaveURL(origin + "/artist/rights?track=" + trackId);
    await expect(page.getByRole("heading", { name: "Rights verification" })).toBeVisible();
    await expect(page.getByRole("heading", { name: trackTitle, exact: true })).toBeVisible();
  });
  await check("Rights Holders distinguishes empty from provider failure and retries the read", async () => {
    trackRead = "empty";
    await go("rights-holders");
    await expect(page.getByText("Prepare your ownership information")).toBeVisible();
    const overview = page.getByRole("region", { name: "Track Declarations" });
    await expect(overviewMetric(overview, "Tracks listed")).toHaveText("0");
    await expect(page.getByRole("link", { name: "Open Rights Review" })).toHaveAttribute("href", "/artist/rights");
    await page.screenshot({ path: path.join(output, "rights-holders-empty.png") });

    trackRead = "failure";
    await go("rights-holders");
    await expect(page.getByText("Rights holders temporarily unavailable")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Prepare your ownership information")).toHaveCount(0);
    await expect(overviewMetric(overview, "Tracks listed")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save account declarations" })).toBeEnabled();
    await expect(page.locator("[name=masterRights]")).toHaveValue("owner");
    assert.doesNotMatch(await page.content(), /TRACK_PROVIDER_DETAIL_CANARY|PRIVATE_HOLDER_CANARY/);
    await page.screenshot({ path: path.join(output, "rights-holders-provider-failure.png") });

    trackRead = "populated";
    await keyboardActivate(page, page.getByRole("link", { name: "Check again" }));
    await expect(page.getByText("Synthetic Holder")).toBeVisible();
    await expect(overviewMetric(overview, "Tracks listed")).toHaveText("1");
    await expect(overviewMetric(overview, "With declarations")).toHaveText("1");
    await expect(overviewMetric(overview, "Without declarations")).toHaveText("0");
    await expect(page.getByText("Rights holders temporarily unavailable")).toHaveCount(0);
    trackRead = "empty";
  });
  await check("Account failure keeps track data visible and retry from the account anchor confirms empty", async () => {
    accountRightsRead = "failure";
    trackRead = "populated";
    await go("rights-holders?error=UNTRUSTED_ERROR#account-declarations");
    const account = page.getByRole("region", { name: "Account Declarations" });
    await expect(account.getByRole("status")).toContainText("We couldn’t load your account declarations");
    await expect(account.getByRole("button", { name: "Save account declarations" })).toHaveCount(0);
    await expect(page.getByText("Synthetic Holder")).toBeVisible();
    assert.doesNotMatch(await page.locator("body").innerText(), /ACCOUNT_PROVIDER_CANARY|UNTRUSTED_ERROR/);
    await page.screenshot({ path: path.join(output, "account-declarations-provider-failure.png") });

    accountRightsRead = "empty";
    await keyboardActivate(page, account.getByRole("button", { name: "Retry account declarations" }));
    await expect(account.getByText("No account declarations saved yet.")).toBeVisible();
    assert.equal(new URL(page.url()).hash, "#account-declarations");
    await expect(account.locator("[name=masterRights]")).toHaveValue("");
    await expect(account.locator("[name=defaultLicensingPreferences]")).toHaveValue("");
    await expect(page.getByText("Synthetic Holder")).toBeVisible();
    accountRightsRead = "populated";
    trackRead = "empty";
  });
  await check("Licensing is list-only, paginated and distinguishes empty from unavailable", async () => {
    await go("licenses");
    await expect(page.getByText("Test record · No commercial rights")).toBeVisible();
    assert.doesNotMatch(await page.content(), /PRIVATE_BUYER_CANARY/);
    await expect(page.getByRole("link", { name: /download/i })).toHaveCount(0);
    await page.getByRole("link", { name: "Next", exact: true }).click();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    const overview = page.getByRole("region", { name: "Licensing Overview" });
    await expect(overviewMetric(overview, "License records")).toHaveText("21");
    await expect(overviewMetric(overview, "On this page")).toHaveText("1");
    await go("licenses?page=3");
    await expect(page.getByText("No records on this page")).toBeVisible();
    await expect(overviewMetric(overview, "License records")).toHaveText("21");
    await expect(overviewMetric(overview, "On this page")).toHaveText("0");
    await page.getByRole("link", { name: "Back to first page" }).click();
    await expect(page.getByText("Page 1 of 2")).toBeVisible();

    licensing = "empty";
    await go("licenses");
    await expect(page.getByText("No licensing activity yet")).toBeVisible();
    await expect(overviewMetric(overview, "License records")).toHaveText("0");
    await page.screenshot({ path: path.join(output, "licenses-empty.png") });

    licensing = "failure";
    await go("licenses?page=2");
    await expect(page.getByText("Licensing activity temporarily unavailable")).toBeVisible();
    await expect(overviewMetric(overview, "License records")).toHaveCount(0);
    await expect(page.getByText("No licensing activity yet")).toHaveCount(0);
    await page.screenshot({ path: path.join(output, "licenses-provider-failure.png") });
    licensing = "populated";
    await keyboardActivate(page, page.getByRole("link", { name: "Try again" }));
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
  });
  let status = { reads: false, drafts: false, uploads: false, processing: false };
  let unavailable = false;
  const mediaActions = [];
  await page.route("**/api/media", route => {
    const { action } = route.request().postDataJSON();
    mediaActions.push(action);
    if (action === "workspace_status") return route.fulfill(unavailable ? { status: 503, json: {} } : { json: status });
    if (action === "list") return route.fulfill({ json: submissionList });
    if (action === "list_deleted") return route.fulfill({ json: deletedList });
    if (action === "restore_draft" && route.request().postDataJSON().submission === deletedSubmission.id) {
      return route.fulfill({ json: {} });
    }
    if (action === "create") return route.fulfill({ json: { submission_id: trackId } });
    if (action === "save_draft") return route.fulfill({ json: { draft_revision: 1 } });
    if (action === "read") return route.fulfill({ json: {
      submission_id: trackId, track_id: null, track_slug: null, revision: 1, draft_revision: 1, draft_data: null,
      source: null, current_source: null, preview: null, artwork: null, waveform: null, selection: { start_ms: null, end_ms: null },
      files: [], derivatives: [], jobs: [], integrity: [], metadata: null, review: null, last_saved_at: testOrder.createdAt,
    } });
    return route.fulfill({ json: [] });
  });
  await check("Disabled drafts block Save, Continue, chooser and drag-and-drop without writes", async () => {
    await go("submit");
    await expect(page.getByText("Draft saving is unavailable.", { exact: true })).toBeVisible();
    for (const name of ["Save draft", "Continue", "Track Details"]) await expect(page.getByRole("button", { name, exact: true })).toBeDisabled();
    const chooser = page.getByLabel("Choose master recording");
    await expect(chooser).toBeDisabled();
    const files = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["synthetic"], "track.wav"));
      return transfer;
    });
    await chooser.locator("xpath=../..").dispatchEvent("drop", { dataTransfer: files });
    await expect(page.getByRole("button", { name: "Try saving again" })).toHaveCount(0);
    assert.deepEqual(mediaActions, ["workspace_status"]);
  });
  await check("Submit Music separates status failure, upload availability and paused processing", async () => {
    unavailable = true;
    await go("submit");
    await expect(page.getByText(/Submission availability could not be checked/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
    unavailable = false;
    status = { ...status, drafts: true, processing: true };
    await go("submit");
    await expect(page.getByText("Private audio uploads are unavailable.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeEnabled();
    await expect(page.getByLabel("Choose master recording")).toBeDisabled();
    status = { ...status, uploads: true, processing: false };
    await go("submit");
    await expect(page.getByText("Audio processing is paused.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue", exact: true })).toBeEnabled();
    await expect(page.getByLabel("Choose master recording")).toBeEnabled();
    status = { reads: false, drafts: false, uploads: false, processing: false };
  });
  await check("Enabled Continue still creates and saves the draft before advancing", async () => {
    status = { reads: true, drafts: true, uploads: true, processing: true };
    await go("submit");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Track Details", exact: true })).toBeVisible();
    await expect(page.locator("[name=title]")).toBeEditable();
    assert.deepEqual(mediaActions.filter(action => action === "create" || action === "save_draft"), ["create", "save_draft"]);
    status = { reads: false, drafts: false, uploads: false, processing: false };
  });
  await check("My Tracks captures populated and first-use layouts with synthetic submissions", async () => {
    submissionList = [submissionDraft, reviewedSubmission];
    for (const [width, height] of [[1440, 1000], [390, 844]]) {
      await page.setViewportSize({ width, height });
      for (const scheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const populated of [true, false]) {
          catalogRead = populated;
          await go("catalog");
          await expect(heading(page, "Your music, organized.")).toBeVisible();
          const submissions = page.getByRole("region", { name: "Saved music submissions" });
          await expect(submissions.getByRole("link", { name: new RegExp(submissionDraft.title) })).toBeVisible();
          const results = populated ? page.getByRole("table", { name: "Artist catalog" })
            : page.getByRole("heading", { name: "Your catalog starts with one track." });
          await expect(results).toBeVisible();
          await page.evaluate(() => document.fonts.ready);
          const metrics = await page.evaluate(() => ({
            heading: Math.round(document.querySelector('[data-testid="artist-catalog"] h1').getBoundingClientRect().top),
            submissions: Math.round(document.querySelector('[aria-label="Saved music submissions"]').getBoundingClientRect().top),
          }));
          const screenshot = `my-tracks-${populated ? "populated" : "empty"}-${width}-${scheme}`;
          console.log("MY TRACKS", screenshot, JSON.stringify(metrics));
          await page.screenshot({ path: path.join(output, screenshot + ".png") });
          if (populated && scheme === "light") {
            await submissions.screenshot({ path: path.join(output, `my-tracks-submissions-${width}.png`) });
          }
        }
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
  });

  await check("My Tracks keyboard order and responsive layout put track results before submissions", async () => {
    catalogRead = true;
    const submissions = page.getByRole("region", { name: "Saved music submissions" });
    const catalog = page.getByTestId("artist-catalog");
    const manage = catalog.getByRole("link", { name: "Manage metadata & publication", exact: true });
    const add = catalog.getByRole("link", { name: "Add track", exact: true });
    const search = catalog.getByRole("searchbox", { name: "Search your catalog" });
    const filter = catalog.getByRole("navigation", { name: "Filter catalog by status" });
    const pagination = catalog.getByRole("navigation", { name: "Catalog pages" });
    const firstTrack = catalog.getByRole("link", { name: trackTitle, exact: true });
    const draft = submissions.getByRole("link", { name: new RegExp(submissionDraft.title) });
    const viewports = [
      [561, "light"], [560, "light"], [600, "light"], [768, "light"], [561, "dark"],
      [1440, "light"], [390, "light"], [320, "light"],
    ];
    for (const [width, scheme] of viewports) {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme: scheme });
      await go("catalog");
      await expect(draft).toBeVisible();
      await expect(manage).toHaveAttribute("href", "/artist/catalog/manage");
      await expect(add).toHaveAttribute("href", "/artist/submit");
      await expect(firstTrack).toHaveAttribute("href", "/artist/tracks/synthetic-night-drive");
      await expect(draft).toHaveAttribute("href", "/artist/submit?draft=" + submissionDraft.id);
      await expect(submissions.getByRole("link", { name: new RegExp(reviewedSubmission.title) }))
        .toHaveAttribute("href", "/artist/submit?draft=" + reviewedSubmission.id);
      await expect(submissions.getByRole("link", { name: "All drafts" })).toHaveAttribute("href", "/artist/submit");
      const headerTargets = await catalog.locator("header a").evaluateAll(actions => actions.map(action => {
        const { left, top, right, bottom, height } = action.getBoundingClientRect();
        const inset = 6;
        const points = [[left + inset, top + inset], [right - inset, top + inset],
          [left + inset, bottom - inset], [right - inset, bottom - inset]];
        return {
          label: action.textContent,
          left: Math.round(left),
          right: Math.round(right),
          fullTarget: left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && height >= 44 &&
            points.every(([x, y]) => action.contains(document.elementFromPoint(x, y))),
        };
      }));
      console.log("MY TRACKS HEADER", width, scheme, JSON.stringify(headerTargets));
      if (width === 561) await page.screenshot({ path: path.join(output, `my-tracks-header-561-${scheme}.png`) });
      assert.equal(headerTargets.length, 2);
      assert.ok(headerTargets.every(target => target.fullTarget),
        `Both header actions must be fully in view and hittable at ${width}px (${scheme})`);

      const layout = await catalog.evaluate(root => {
        const bounds = root.getBoundingClientRect();
        const section = root.querySelector('[aria-label="Saved music submissions"]');
        const pagination = root.querySelector('[aria-label="Catalog pages"]');
        const heading = root.querySelector("h1");
        const actions = [...root.querySelectorAll("header a"), ...section.querySelectorAll("a")];
        return {
          first: heading.getBoundingClientRect().top < pagination.getBoundingClientRect().top,
          last: section.getBoundingClientRect().top >= pagination.getBoundingClientRect().bottom,
          fits: document.documentElement.scrollWidth <= innerWidth + 1,
          clippedActions: actions.filter(action => {
            const rect = action.getBoundingClientRect();
            return rect.left < bounds.left - 1 || rect.right > bounds.right + 1 || rect.right > innerWidth + 1;
          }).map(action => action.textContent),
        };
      });
      assert.deepEqual(layout, { first: true, last: true, fits: true, clippedActions: [] }, `Catalog layout at ${width}px`);
      await catalog.getByRole("button", { name: "About your catalog" }).focus();
      for (const target of [add, manage, catalog.getByRole("button", { name: "About Discoverable" }), search]) {
        await page.keyboard.press("Tab");
        await expect(target).toBeFocused();
      }
      await pagination.getByRole("link", { name: "Next" }).focus();
      await page.keyboard.press("Tab");
      await expect(submissions.getByRole("link", { name: "All drafts" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(draft).toBeFocused();
    }

    await search.fill("Synthetic");
    await catalog.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page).toHaveURL(/query=Synthetic/);
    await filter.getByRole("link", { name: "Draft", exact: true }).click();
    await expect(filter.getByRole("link", { name: "Draft", exact: true })).toHaveAttribute("aria-current", "page");
    await pagination.getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/query=Synthetic&status=draft&page=2$/);
    await expect(catalog.getByRole("link", { name: "Synthetic Instrumental 13", exact: true })).toBeVisible();
    await expect(draft).toBeVisible();
  });

  await check("My Tracks keeps management on first use and supports absent, active and deleted submissions", async () => {
    submissionList = [];
    const submissions = page.getByRole("region", { name: "Saved music submissions" });
    const loadCatalog = async () => {
      const listed = ["list", "list_deleted"].map(action => page.waitForResponse(response =>
        response.url().endsWith("/api/media") && response.request().postDataJSON()?.action === action));
      await go("catalog");
      await Promise.all(listed);
    };
    await loadCatalog();
    await expect(submissions).toHaveCount(0);
    await expect(page.getByRole("table", { name: "Artist catalog" })).toBeVisible();

    catalogRead = false;
    await loadCatalog();
    await expect(submissions).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Your catalog starts with one track." })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add track", exact: true })).toHaveAttribute("href", "/artist/submit");
    const manage = page.getByRole("link", { name: "Manage metadata & publication", exact: true });
    await page.keyboard.press("Tab");
    await manage.focus();
    assert.ok(await manage.evaluate(element => element.matches(":focus-visible") && getComputedStyle(element).boxShadow !== "none"));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(origin + "/artist/catalog/manage");
    await expect(heading(page, "Catalog metadata & publication")).toBeVisible();

    deletedList = [deletedSubmission];
    await loadCatalog();
    await expect(submissions.getByRole("link", { name: "All drafts" })).toBeVisible();
    const deleted = submissions.locator("details").filter({ hasText: "Deleted drafts (1)" });
    await deleted.locator("summary").press("Enter");
    await expect(deleted).toHaveJSProperty("open", true);
    const restore = deleted.getByRole("listitem").filter({ hasText: deletedSubmission.title })
      .getByRole("button", { name: /^Restore/ });
    await expect(restore).toBeVisible();
    await restore.click();
    await expect(submissions.getByRole("link", { name: new RegExp(deletedSubmission.title) }))
      .toHaveAttribute("href", "/artist/submit?draft=" + deletedSubmission.id);
    await submissions.getByRole("link", { name: "All drafts" }).click();
    await expect(page).toHaveURL(origin + "/artist/submit");
    await expect(heading(page, "Submit Music")).toBeVisible();

    deletedList = [];
    submissionList = [submissionDraft];
    await loadCatalog();
    await submissions.getByRole("link", { name: new RegExp(submissionDraft.title) }).click();
    await expect(page).toHaveURL(origin + "/artist/submit?draft=" + submissionDraft.id);
    await expect(heading(page, "Submit Music")).toBeVisible();
    submissionList = [];
    await page.setViewportSize({ width: 1440, height: 1000 });
  });

  await check("Contextual help supports narrow touch screens, hover, keyboard and form safety", async () => {
    const tooltip = page.getByRole("tooltip");
    const rightsTerms = [
      ["About With declarations", /at least one.*incomplete or unverified/, "with-declarations"],
      ["About Without declarations", /zero declared rights-holder entries/, "without-declarations"],
    ];
    const pages = [
      ["dashboard", ["About Live tracks", "About recorded earnings", "About your net earnings"]],
      ["catalog?status=discoverable", ["About Discoverable"]],
      ["licenses", ["About On this page", "About order amount", "About contract", "About payment hold", "About agreement"]],
      ["earnings", ["About recorded earnings", "About unposted allocations", "About paid to you", "About recorded payouts"]],
      ["payout-settings", ["About transfer setup", "About sandbox bank payouts", "About live bank payouts"]],
      ["submit", ["About the master recording"]],
      ["profile", ["About profile visibility"]],
      ["account-security", ["About authenticator verification"]],
    ];

    async function expectVisibleTipInViewport(control) {
      await expect(control).toHaveAttribute("type", "button");
      await expect(control).toHaveAttribute("aria-expanded", "true");
      const id = await control.getAttribute("aria-describedby");
      assert.ok(id);
      await expect(tooltip).toHaveAttribute("id", id);
      const inViewport = await tooltip.evaluate(element => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        const corners = [[left + 4, top + 4], [right - 4, top + 4], [left + 4, bottom - 4], [right - 4, bottom - 4]];
        return left >= 0 && top >= 0 && right <= document.documentElement.clientWidth + 1 &&
          bottom <= document.documentElement.clientHeight + 1 &&
          corners.every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
      });
      assert.ok(inViewport, "Tooltip should be visible and inside the viewport: " + await control.getAttribute("aria-label"));
    }

    await page.setViewportSize({ width: 1440, height: 1000 });
    trackRead = "populated";
    await go("rights-holders");
    const withDeclarations = page.getByRole("button", { name: rightsTerms[0][0], exact: true });
    await withDeclarations.hover();
    await expect(tooltip).toContainText(rightsTerms[0][1]);
    await expectVisibleTipInViewport(withDeclarations);
    const hoverBox = await tooltip.boundingBox();
    assert.ok(hoverBox);
    await page.mouse.move(hoverBox.x + hoverBox.width / 2, hoverBox.y + 6);
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await page.mouse.move(1, 1);
    await page.keyboard.press("Tab");
    await withDeclarations.focus();
    await expect(withDeclarations).toBeFocused();
    await expectVisibleTipInViewport(withDeclarations);
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
    await expect(withDeclarations).toBeFocused();

    for (const [width, height, scheme] of [[320, 568, "light"], [320, 568, "dark"], [390, 844, "light"], [390, 844, "dark"]]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      trackRead = "populated";
      await go("rights-holders");
      for (const [label, copy, filename] of rightsTerms) {
        const control = page.getByRole("button", { name: label, exact: true });
        assert.ok(await control.evaluate(button => {
          const label = button.closest("dt").firstElementChild.getBoundingClientRect();
          const icon = button.getBoundingClientRect();
          return icon.left >= label.right && icon.left - label.right <= 6 &&
            icon.top < label.bottom && icon.bottom > label.top;
        }), "The declaration help control should sit alongside its label");
        await control.tap();
        await expect(tooltip).toContainText(copy);
        await expectVisibleTipInViewport(control);
        await page.screenshot({ path: path.join(output, `rights-help-${filename}-${width}-${scheme}.png`) });
        await control.tap();
        await expect(tooltip).toBeHidden();
      }
      for (const [route, labels] of pages) {
        trackRead = route === "dashboard" ? "populated" : "empty";
        await go(route);
        for (const label of labels) {
          const control = page.getByRole("button", { name: label, exact: true });
          await control.tap();
          await expectVisibleTipInViewport(control);
          await page.keyboard.press("Escape");
          await expect(tooltip).toBeHidden();
        }
      }
    }
    await go("rights-holders#account-declarations");
    const account = page.getByRole("region", { name: "Account Declarations" });
    const accountForm = account.locator("form");
    await accountForm.evaluate(form => {
      form.addEventListener("submit", event => {
        event.preventDefault();
        form.dataset.helpSubmit = "true";
      });
    });
    const declarationHelp = account.getByRole("button", { name: "About account declarations" });
    await declarationHelp.press("Enter");
    await expectVisibleTipInViewport(declarationHelp);
    await expect(accountForm).not.toHaveAttribute("data-help-submit", "true");
    assert.equal(savedProfile, undefined);
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
  });

  await check("Chrome desktop and mobile screenshots, keyboard and touch information controls", async () => {
    const routes = ["dashboard", "catalog", "rights-holders", "licenses", "earnings", "payout-settings", "profile", "account-security", "submit"];
    for (const [width, height, scheme] of [[1440, 1000, "light"], [1440, 1000, "dark"], [390, 844, "light"], [390, 844, "dark"]]) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      for (const route of routes) {
        trackRead = route === "rights-holders" ? "populated" : "empty";
        await go(route);
        const title = page.locator("#artist-main h1").first();
        await expect(title).toBeVisible();
        const typography = await title.evaluate(element => {
          const style = getComputedStyle(element);
          return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight) };
        });
        const prominent = ["dashboard", "catalog", "profile", "earnings"].includes(route);
        assert.equal(typography.size, width === 390 ? (prominent ? 30 : 27) : (prominent ? 44 : 32), route);
        assert.ok(typography.weight >= 600, route);
        console.log(`HEADING ${route} ${width} ${scheme} ${typography.size}px`);
        await page.screenshot({ path: path.join(output, `${route}-${width}-${scheme}.png`), animations: "disabled" });
        const layout = await page.locator("#artist-main").evaluate(main => {
          const viewport = document.documentElement.clientWidth;
          const outer = document.documentElement.scrollWidth;
          const overflow = outer > viewport + 1 ? Array.from(document.querySelectorAll("body *")).flatMap(element => {
            const box = element.getBoundingClientRect();
            return box.right > viewport + 1 ? [{ tag: element.tagName, id: element.id, right: Math.round(box.right) }] : [];
          }).slice(-15) : [];
          return { viewport, outer, width: main.clientWidth, content: main.scrollWidth, overflow };
        });
        assert.ok(layout.content <= layout.width + 1 && layout.outer <= width + 1, `${route} ${width}px ${scheme}: ${JSON.stringify(layout)}`);
      }
    }
    await page.getByRole("button", { name: "Open artist navigation" }).focus();
    await page.keyboard.press("Enter");
    const nav = page.getByRole("navigation", { name: "Artist workspace" });
    for (const title of ["My Tracks", "Submit Music", "Rights Holders", "Licenses", "Payout Settings"]) {
      const item = nav.getByRole("link", { name: title, exact: true });
      await expect(item).toBeVisible();
      assert.ok(await item.evaluate(link => Number(getComputedStyle(link).fontWeight) >= 650));
    }
    await nav.getByRole("link", { name: "Licenses", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(heading(page, "Licensing Activity")).toBeVisible();
    const info = page.getByRole("button", { name: "About Licensing Activity" });
    await page.keyboard.press("Tab");
    await info.focus();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toBeHidden();
    await info.hover();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await page.mouse.move(1, 1);
    await info.tap();
    await expect(page.getByRole("tooltip")).toBeVisible();
    const tip = await page.getByRole("tooltip").boundingBox();
    assert.ok(tip.x >= 0 && tip.x + tip.width <= 390);
    await info.tap();
    await expect(page.getByRole("tooltip")).toBeHidden();
  });
  await check("Artist sidebar and mobile drawer preserve link order, destinations and selected states", async () => {
    const expected = [
      ["Overview", "/artist/dashboard"],
      ["My Tracks", "/artist/catalog"],
      ["Submit Music", "/artist/submit"],
      ["Rights Holders", "/artist/rights-holders"],
      ["Licenses", "/artist/licenses"],
      ["Earnings", "/artist/earnings"],
      ["Payout Settings", "/artist/payout-settings"],
      ["Profile", "/artist/profile"],
      ["Security", "/artist/account-security"],
      ["Log out", null],
    ];
    const changed = [
      ["My Tracks", "/artist/catalog", "Your music, organized."],
      ["Licenses", "/artist/licenses", "Licensing Activity"],
      ["Earnings", "/artist/earnings", "Finances"],
      ["Security", "/artist/account-security", "Account Security"],
    ];
    const drawer = page.getByRole("dialog", { name: "Artist workspace", exact: true });
    const sidebar = page.locator("aside").filter({ has: page.getByRole("navigation", { name: "Artist workspace", exact: true }) });

    for (const { width, height, mobile } of [{ width: 1440, height: 1000, mobile: false }, { width: 390, height: 844, mobile: true }]) {
      await page.setViewportSize({ width, height });
      await go("dashboard");
      const menu = mobile ? drawer : sidebar;
      const openMenu = async () => {
        if (mobile) await page.getByRole("button", { name: "Open artist navigation" }).click();
        await expect(menu).toBeVisible();
      };
      const expectSelected = async (label, href) => {
        const selected = menu.locator('[aria-current="page"]');
        await expect(selected).toHaveCount(1);
        await expect(selected).toHaveText(label);
        await expect(selected).toHaveAttribute("href", href);
      };

      await openMenu();
      const entries = await menu.locator('a[href^="/artist/"], button[type="submit"]').evaluateAll(nodes =>
        nodes.map(node => [node.textContent.trim(), node.getAttribute("href")]));
      assert.deepEqual(entries, expected);
      await expectSelected("Overview", "/artist/dashboard");

      for (const [label, href, pageHeading] of changed) {
        await menu.getByRole("link", { name: label, exact: true }).click();
        await expect(page).toHaveURL(origin + href);
        await expect(heading(page, pageHeading)).toBeVisible();
        if (mobile) await expect(drawer).toBeHidden();
        await openMenu();
        await expectSelected(label, href);
      }
      await page.screenshot({ path: path.join(output, "artist-navigation-" + width + ".png") });
      if (mobile) await page.getByRole("button", { name: "Close artist navigation" }).click();
    }
  });
  await check("Profile saves through the existing action and Buyer Preview only shows public fields", async () => {
    await go("profile");
    await page.locator("[name=artistName]").fill("Synthetic Updated Stage");
    await page.locator("[name=legalName]").fill("PRIVATE_PROFILE_CANARY");
    await page.locator("[name=country]").selectOption("US");
    await expect(page.locator("[name=masterRights], [name=defaultLicensingPreferences]")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Related account settings" })
      .getByRole("link", { name: "Rights Holders", exact: true }))
      .toHaveAttribute("href", "/artist/rights-holders#account-declarations");
    await page.locator("[name=acceptNotice]").check();
    await page.getByRole("button", { name: "Save profile changes" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Profile saved" })).toBeVisible();
    assert.equal(savedProfile.p_private.identity.legalName, "PRIVATE_PROFILE_CANARY");
    assert.equal(Object.hasOwn(savedProfile.p_private, "declarations"), false);
    const documentRequest = page.waitForRequest(request => request.isNavigationRequest() && new URL(request.url()).pathname === "/artist/profile/preview");
    await page.getByRole("link", { name: "Open Buyer Preview" }).click();
    await documentRequest;
    await expect(page.getByTestId("artist-buyer-preview")).toContainText("Synthetic Updated Stage");
    assert.doesNotMatch(await page.content(), /PRIVATE_PROFILE_CANARY/);
  });
  await check("Production payout facts show separate unavailable capabilities with no setup action", async () => {
    await go("payout-settings");
    await expect(heading(page, "Payout Settings")).toBeVisible();
    await expect(page.getByText("Transfer Setup", { exact: true })).toBeVisible();
    await expect(page.getByText("Sandbox Bank Payouts", { exact: true })).toBeVisible();
    await expect(page.getByText("Live Bank Payouts", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue to Stripe" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open Finances" })).toHaveAttribute("href", "/artist/earnings");
    await expect(page.getByText("No email on file")).toBeVisible();
    await expect(page.getByText("No name on file")).toBeVisible();
  });
  await check("Payout Settings keeps the page usable during a contact failure and retries the read", async () => {
    payoutRead = "failure";
    await go("payout-settings");
    await expect(heading(page, "Payout Settings")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Payout contact details are temporarily unavailable.")).toBeVisible();
    await expect(page.getByText("No email on file")).toHaveCount(0);
    await expect(page.getByText("No name on file")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Payout Availability" })).toContainText("Unavailable");
    await expect(page.getByRole("button", { name: "Continue to Stripe" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open Finances" })).toBeVisible();
    assert.doesNotMatch(await page.content(), /PAYOUT_PROVIDER_DETAIL_CANARY/);
    await page.screenshot({ path: path.join(output, "payout-settings-contact-failure.png") });

    payoutRead = "populated";
    await page.getByRole("link", { name: "Check again" }).click();
    await expect(page.getByText(payoutEmail)).toBeVisible();
    await expect(page.getByText("Payout contact details are temporarily unavailable.")).toHaveCount(0);
    payoutRead = "empty";
  });
  await check("Signed-in Security stays in Artist navigation and recovery is explicit", async () => {
    await go("account-security");
    await expect(heading(page, "Account Security")).toBeVisible();
    await expect(page.getByText("Signed in as " + fixture.artist.email)).toBeVisible();
    await expect(page.getByRole("link", { name: "Request a password reset" })).toHaveAttribute("href", "/forgot-password");
    await expect(page.getByRole("link", { name: "Open verification" })).toHaveAttribute("href", "/account/security");
    await context.clearCookies();
    await go("account-security");
    await page.waitForURL(/\/login/);
  });
  await check("Revoked Artist sessions cannot load rights or payout data", async () => {
    await page.goto(origin + "/login");
    await page.locator("[name=email]").fill(fixture.artist.email);
    await page.locator("[name=password]").fill(fixture.artist.password);
    await page.getByTestId("login-submit").click();
    await page.waitForURL(/\/artist\/dashboard/);

    trackRead = "populated";
    payoutRead = "populated";
    fixture.invalidate(fixture.artist.id);
    const privateReads = ["/rest/v1/tracks", "/rest/v1/rpc/get_own_artist_finance", "/rest/v1/rpc/read_completed_artist_account_rights"];
    const priorReads = fixture.calls.filter(call => privateReads.includes(call.path)).length;
    for (const route of ["rights-holders", "payout-settings"]) {
      await go(route);
      await page.waitForURL(/\/login/);
      assert.doesNotMatch(await page.content(), /Synthetic Holder|synthetic-payout@fixture.invalid/);
    }
    const finalReads = fixture.calls.filter(call => privateReads.includes(call.path)).length;
    assert.equal(finalReads, priorReads);
  });
  assert.deepEqual(pageErrors, []);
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
