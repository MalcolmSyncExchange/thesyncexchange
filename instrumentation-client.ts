import { sentryOptions } from "./lib/sentry-policy";

const options = sentryOptions(
  process.env.NEXT_PUBLIC_SENTRY_DSN,
  process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  process.env.NEXT_PUBLIC_SENTRY_RELEASE,
);

if (options) {
  void import("@sentry/nextjs").then(sdk => sdk.init(options)).catch(() => {
    // Monitoring must never interrupt access to the app.
  });
}
