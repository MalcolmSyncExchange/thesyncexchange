import { sentryOptions } from "./lib/sentry-policy";

const options = sentryOptions(
  process.env.NEXT_PUBLIC_SENTRY_DSN,
  process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  process.env.NEXT_PUBLIC_SENTRY_RELEASE,
);

let reportTransition: typeof import("@sentry/nextjs").captureRouterTransitionStart | undefined;

export const onRouterTransitionStart: typeof import("@sentry/nextjs").captureRouterTransitionStart = (...args) => {
  reportTransition?.(...args);
};

if (options) {
  void import("@sentry/nextjs").then(sdk => {
    sdk.init(options);
    reportTransition = sdk.captureRouterTransitionStart;
    window.addEventListener("error", () => sdk.logger.error("Browser exception"));
  }).catch(() => {
    // Monitoring must never interrupt access to the app.
  });
}
