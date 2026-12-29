import test from "node:test";
import assert from "node:assert/strict";
import { safeEvent, sentryOptions } from "../lib/sentry-policy.ts";

const dsn = "https://" + "a".repeat(32) + "@o123.ingest.us.sentry.io/10";
test("reporting requires a valid hosted DSN and explicit environment", () => {
  for (const url of [undefined, "", dsn+"?secret=1", dsn.replace("sentry.io","untrusted.invalid")]) {
    assert.equal(sentryOptions(url, "production"), undefined);
  }
  assert.equal(sentryOptions(dsn, "development"), undefined);
  assert.equal(sentryOptions(dsn), undefined);
  assert.equal(sentryOptions(dsn, "preview").environment, "preview");
});

test("SDK options limit sensitive data, logs, span attributes and metrics", () => {
  const settings = sentryOptions(dsn, "staging");
  assert.equal(settings.tracesSampleRate, 0.1);
  assert.equal(sentryOptions(dsn, "local").tracesSampleRate, 1);
  const span = settings.beforeSendSpan({ name:"private", attributes:{"sentry.op":"http.server", headers:"private"}, links:[{data:"private"}] });
  assert.equal(span.name,"http.server");
  assert.doesNotMatch(JSON.stringify(span),/private/);
  const log = settings.beforeSendLog({level:"error",message:"Server request failed",attributes:{token:"private"}});
  assert.equal(log.message,"Server request failed");
  assert.doesNotMatch(JSON.stringify(log),/private/);
  assert.equal(settings.beforeSendLog({}), null);
  assert.equal(settings.beforeSendMetric({}), null);
  assert.deepEqual(settings.dataCollection.httpBodies, []);
  assert.equal(settings.dataCollection.cookies, false);
  assert.equal(settings.dataCollection.userInfo, false);
  assert.equal(settings.dataCollection.databaseQueryData, false);
  assert.equal(settings.dataCollection.stackFrameVariables, false);
  assert.equal(settings.dataCollection.httpHeaders, false);
});

test("only code locations and diagnostic codes survive the event filter", () => {
  const hint = { attachments: [{ filename: "private" }] };
  const event = safeEvent({
    request: { url: "private", data: "private" }, user: { email: "private" },
    tags: { operation: "buyer_order_load_failed", customer: "private" },
    server_name: "private", breadcrumbs:[{message:"private"}], extra: { input:"private" },
    exception: {values:[{type: "TypeError",value:"private",stacktrace:{frames:[
      { filename:"/Users/private/app/api/billing/route.ts?key=private",lineno:14,vars:{key:"private"} },
      { filename:"https://private/account/123" }
    ]}}]},
  },hint);
  assert.equal(event.exception.values[0].type, "TypeError");
  assert.equal(event.exception.values[0].value, "buyer_order_load_failed");
  assert.equal(event.exception.values[0].stacktrace.frames[0].filename,"app/api/billing/route.ts");
  assert.equal(event.exception.values[0].stacktrace.frames[0].lineno,14);
  assert.doesNotMatch(JSON.stringify([event,hint]), /private/);
  assert.equal(safeEvent({message:"private"},{}),null);
});

test("SDK delivers a scrubbed server error to an in-memory transport without network access", async () => {
  const sdk = await import("@sentry/nextjs");
  const envelopes = [];
  const options = sentryOptions(dsn, "preview", "a".repeat(40));
  sdk.init({ ...options, transport: () => ({
    send: async envelope => { envelopes.push(envelope); return {statusCode:200}; },
    flush: async () => true,
  }) });
  try {
    sdk.captureException(new Error("private-token"), {tags:{operation:"buyer_profile_update_failed"},extra:{customer:"private-customer"}});
    await sdk.flush(3000);
    const events=envelopes.flatMap(e=>e[1]).filter(([header])=>header.type==="event");
    assert.equal(events.length,1);
    assert.equal(events[0][1].exception.values[0].value,"buyer_profile_update_failed");
    assert.equal(events[0][1].environment,"preview");
    assert.doesNotMatch(JSON.stringify(envelopes),/private-token|private-customer/);
  } finally { await sdk.close(1000); }
});
