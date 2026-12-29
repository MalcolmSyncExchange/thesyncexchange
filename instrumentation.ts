import type { Instrumentation } from "next";
import { sentryOptions } from "./lib/sentry-policy";

const options = sentryOptions(process.env.SENTRY_DSN, process.env.SENTRY_ENVIRONMENT, process.env.COMMIT_REF);

export async function register() {
  if (!options || process.env.NEXT_RUNTIME !== "nodejs") return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.init(options);
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (!options || process.env.NEXT_RUNTIME !== "nodejs") return;
  const Sentry = await import("@sentry/nextjs");
  await Sentry.captureRequestError(error, request, context);
};
