import type { ErrorEvent, EventHint, ExhaustiveDataCollection } from "@sentry/nextjs";

// Keep error codes and application frames. Never forward a raw request or exception message.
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
  // Ignore third-party scripts, request paths, and local machine paths.
  return file.match(/(?:^|\/)((?:_next\/static\/chunks|\.next\/server|app|services|lib|components)\/[\w.()[\]/-]{1,180}\.[cm]?[jt]sx?)$/)?.[1];
}

export function safeEvent(event: ErrorEvent, hint: EventHint): ErrorEvent | null {
  if (hint.attachments) hint.attachments = [];
  const code = event.tags?.operation;
  const operation = typeof code === "string" && /^[a-z][a-z_]{1,68}_(?:failed|invalid|missing)$/.test(code) ? code : undefined;
  const exceptions = event.exception?.values;
  if (!exceptions?.length) return null;
  return {
    type: undefined, event_id: event.event_id, timestamp: event.timestamp, platform: "javascript",
    environment: event.environment, release: event.release, level: event.level,
    tags: operation ? { operation } : undefined,
    fingerprint: operation ? ["{{ default }}", operation] : undefined,
    exception: {
      values: exceptions.map(ex => ({
        type: /^(?:Type|Range|Reference|Syntax|URI|Aggregate|Timeout|Abort)?Error$/.test(ex.type ?? "") ? ex.type : "Error",
        value: operation ?? "Application error",
        mechanism: ex.mechanism ? { type: "generic", handled: ex.mechanism.handled } : undefined,
        stacktrace: { frames: (ex.stacktrace?.frames ?? []).flatMap(frame => {
          const filename = codeFrame(frame.filename);
          return filename ? [{ filename, lineno: frame.lineno, colno: frame.colno, in_app: true }] : [];
        }) },
      })),
    },
  };
}

export function sentryOptions(dsn?: string, environment?: string, revision?: string) {
  // Setting an arbitrary URL or a build-only token must never enable reporting.
  if (!dsn || !/^https:\/\/[a-f0-9]{32}@o\d+\.ingest(?:\.[a-z0-9-]+)?\.sentry\.io\/\d+$/.test(dsn)) return;
  if (!environment || !["preview", "staging", "production"].includes(environment)) return;
  return {
    dsn, environment, release: /^[a-f0-9]{40}$/.test(revision ?? "") ? revision : undefined,
    dataCollection, maxBreadcrumbs: 0, tracePropagationTargets: [], sendClientReports: false,
    beforeSend: safeEvent, beforeSendLog: () => null, beforeSendMetric: () => null,
    tracesSampler: () => false,
  };
}
