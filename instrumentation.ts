import type { Instrumentation } from "next";
import { sentryOptions } from "./lib/sentry-policy";

const options = sentryOptions(process.env.SENTRY_DSN, process.env.SENTRY_ENVIRONMENT, process.env.COMMIT_REF);

export async function register() {
  if (!options) return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.init(options);
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (!options) return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.logger.error("Server request failed");
  await Sentry.captureRequestError(error, request, context);
  await Sentry.flush(1500);
};
