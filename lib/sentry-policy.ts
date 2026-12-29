import type { ErrorEvent, EventHint, ExhaustiveDataCollection, Log } from "@sentry/nextjs";

type Options = Parameters<typeof import("@sentry/nextjs").init>[0];
type Span = Parameters<NonNullable<Options["beforeSendSpan"]>>[0];

// Explicitly review every data category on SDK upgrades.
export const dataCollection = {
  userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false }, mcp: { inputs: false, outputs: false },
  databaseQueryData: false, queues: false, hostName: false,
  stackFrameVariables: false, frameContextLines: 0,
} satisfies ExhaustiveDataCollection;

function codeFrame(path?: string) {
  if (!path) return;
  const file = path.split(/[?#]/, 1)[0].replaceAll("\\", "/");
  if (file.includes("/node_modules/")) return;
  return file.match(/(?:^|\/)((?:_next\/static\/chunks|\.next\/(?:dev\/)?server|(?:src\/)?(?:app|services|lib|components))\/[\w.()[\]/-]{1,180}\.[cm]?[jt]sx?)$/)?.[1];
}

function operationCode(input: unknown) {
  return typeof input === "string" && /^[a-z][a-z_]{1,68}_(?:failed|invalid|missing)$/.test(input) ? input : undefined;
}

export function safeEvent(event: ErrorEvent, hint: EventHint): ErrorEvent | null {
  if (hint.attachments) hint.attachments = [];
  const operation = operationCode(event.tags?.operation);
  const exceptions = event.exception?.values;
  if (!exceptions?.length) return null;
  const trace = event.contexts?.trace;
  // Keep the same normalized paths in frames and debug images for private map lookup.
  const images = (event.debug_meta?.images ?? []).flatMap(image => {
    if (image.type !== "sourcemap" || !/^[0-9a-f-]{36}$/i.test(image.debug_id)) return [];
    const file = codeFrame(image.code_file);
    return file ? [{ type: "sourcemap" as const, code_file: file, debug_id: image.debug_id }] : [];
  });
  return {
    type: undefined, event_id: event.event_id, timestamp: event.timestamp, platform: "javascript",
    environment: event.environment, release: event.release, level: event.level,
    contexts: trace ? { trace: { trace_id: trace.trace_id, span_id: trace.span_id } } : undefined,
    debug_meta: images.length ? { images } : undefined,
    tags: operation ? { operation } : undefined,
    fingerprint: operation ? ["{{ default }}", operation] : undefined,
    exception: {
      values: exceptions.map(ex => ({
        type: /^(?:Type|Range|Reference|Syntax|URI|Aggregate|Timeout|Abort)?Error$/.test(ex.type ?? "") ? ex.type : "Error",
        value: event.environment === "local" && /^Sentry test error [0-9]{13}$/.test(ex.value ?? "")
          ? ex.value : operation ?? "Application error",
        mechanism: ex.mechanism ? { type: "generic", handled: ex.mechanism.handled } : undefined,
        stacktrace: { frames: (ex.stacktrace?.frames ?? []).flatMap(frame => {
          const filename = codeFrame(frame.filename);
          return filename ? [{ filename, lineno: frame.lineno, colno: frame.colno, in_app: true }] : [];
        }) },
      })),
    },
  };
}

// No console forwarding. Only the explicit application diagnostics below are allowed.
function safeLog(log: Log, environment: string, release?: string): Log | null {
  if (!["Server request failed", "Application operation failed", "Browser exception"].includes(log.message)) return null;
  const operation = operationCode(log.attributes?.operation);
  return { level: log.level, message: log.message, attributes: { "sentry.environment": environment, ...(release ? { "sentry.release": release } : {}), ...(operation ? { operation } : {}) } };
}

function safeSpan(span: Span, environment: string, release?: string): Span {
  const op = span.attributes["sentry.op"];
  const category = typeof op === "string" && /^(?:http\.server|http\.client|pageload|navigation|db|resource\.script|function|ui\.action\.click|nextjs\.request|render|app\.request)$/.test(op)
    ? op : span.is_segment ? "app.request" : "app.operation";
  // Send timing, status and correlation IDs without request paths, input or SQL.
  return {
    trace_id: span.trace_id, span_id: span.span_id, parent_span_id: span.parent_span_id,
    start_timestamp: span.start_timestamp, end_timestamp: span.end_timestamp,
    status: span.status, is_segment: span.is_segment, name: category,
    attributes: { "sentry.op": category, "sentry.environment": environment, ...(release ? { "sentry.release": release } : {}) },
  };
}

export function sentryOptions(dsn?: string, environment?: string, revision?: string) {
  if (!dsn || !/^https:\/\/[a-f0-9]{32}@o\d+\.ingest(?:\.[a-z0-9-]+)?\.sentry\.io\/\d+$/.test(dsn)) return;
  if (!environment || !["local", "preview", "staging", "production"].includes(environment)) return;
  const release = /^[a-f0-9]{40}$/.test(revision ?? "") ? revision : undefined;
  return {
    dsn, environment, release, dataCollection, maxBreadcrumbs: 0,
    tracePropagationTargets: [], sendClientReports: false,
    beforeSend: safeEvent, beforeSendLog: (log: Log) => safeLog(log, environment, release), beforeSendMetric: () => null,
    tracesSampleRate: environment === "local" ? 1 : 0.1,
    beforeSendSpan: (span: Span) => safeSpan(span, environment, release),
  };
}
