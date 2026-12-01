"use server";

import { consumeRecoveryGrant } from "@/services/auth/recovery";

import { parseArtistIdentity, parseArtistDeclarations } from "@/lib/artist/account-contract";

import { isDedicatedStagingIdentity } from "@/lib/health/payment-readiness";

import { captureForUser, capturePersistedSignup } from "@/services/analytics/actor";

import { authAttempt, hasPrivilegedAssurance, isValidAuthEmail, isValidNewPassword, isDuplicateSignup, safeAuthError, LOGIN_FAILED_MESSAGE, SIGNUP_CHECK_EMAIL_MESSAGE, AUTH_UNAVAILABLE_MESSAGE, PASSWORD_REQUIREMENTS_MESSAGE } from "@/services/auth/security";

import type { SupabaseClient } from "@supabase/supabase-js";
import { clearAccountCookies } from "@/services/auth/cookies";
import { headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";

import { env, getDeploymentTarget, hasSupabaseEnv } from "@/lib/env";
import { reportOperationalError, reportOperationalEvent } from "@/lib/monitoring";
import { isAbsoluteAssetReference } from "@/lib/storage";
import { normalizeArtistAvatar } from "@/services/storage/avatar-validation";
import { uploadManagedAsset } from "@/services/storage/assets";
import { getArtistOnboardingState } from "@/services/auth/onboarding";
import { deleteOwnAvatar } from "@/services/storage/avatar-cleanup";
import { createAdminSupabaseClient } from "@/services/supabase/admin";
import {
  artistLicensingSchema,
  assertArtistStepTransition,
  parseArtistOnboardingVersion,
  getArtistStepIndex,
  validateArtistCompletion,
  getNextArtistStep,
  getNextBuyerStep,
  getValidationErrorMessage,
  parseArtistBasics,
  parseArtistFirstTrack,
  parseArtistLicensing,
  parseArtistProfile,
  parseBuyerBasics,
  parseBuyerInterests,
  parseBuyerProfile
} from "@/lib/validation/onboarding";
import {
  getDemoArtistProfile,
  getDemoBuyerProfile,
  getDemoDirectoryUserByEmail,
  setDemoSession,
  toSessionUser,
  upsertDemoArtistProfile,
  upsertDemoBuyerProfile,
  upsertDemoDirectoryUser
} from "@/services/auth/demo-store";
import { selectUserProfileCompat, upsertUserProfileCompat } from "@/services/auth/user-profiles";
import { reconcileAppUserProfile } from "@/services/auth/reconcile-app-user.mjs";
import { createServerSupabaseClient } from "@/services/supabase/server";
import { getSessionUser, resolveOnboardingPath, resolvePostLoginRedirect, resolveRoleRedirect, resolveStoredOnboardingCompletion } from "@/services/auth/session";
import {
  DEMO_ACCOUNT_NOT_FOUND_MESSAGE,
  FORGOT_PASSWORD_UNAVAILABLE_MESSAGE,
  RESET_PASSWORD_SESSION_MISSING_MESSAGE,
  SUPABASE_AUTH_NOT_CONFIGURED_MESSAGE,
  buildPasswordResetRedirectUrl,
  buildAuthCallbackRedirectUrl,
  canUpdatePasswordWithSession,
  getMissingLoginAccountMessage,
  normalizeAuthEmail,
  requestPasswordResetEmail,
  resolveAuthMode,
  resolveSafeNextPath,
  type ForgotPasswordActionState
} from "@/services/auth/auth-flow";
import { buildBuyerProfileUpsert } from "@/services/auth/buyer-onboarding";
import { requireActiveArtistAccount } from "@/services/artist/account";
import type { Database } from "@/types/database";
import type { SessionUser, UserRole } from "@/types/models";

const TRUSTED_PROFILE_ROLE_ASSIGNMENT_ERROR =
  "Trusted profile role assignment is unavailable. Contact support before continuing.";

function parseRole(rawRole: unknown): UserRole | null {
  if (rawRole === "artist" || rawRole === "buyer" || rawRole === "admin") {
    return rawRole;
  }

  return null;
}

function parseSignupRole(rawRole: unknown): "artist" | "buyer" | null {
  if (rawRole === "artist" || rawRole === "buyer") {
    return rawRole;
  }

  return null;
}

function resolveSignupPath(role: UserRole | null) {
  if (role === "buyer") return "/signup/buyer";
  if (role === "admin") return "/signup";
  if (!role) return "/signup";
  return "/signup/artist";
}

function resolveSignupReturnPath(formData: FormData, role: UserRole | null) {
  const raw = String(formData.get("returnTo") || "").trim();
  return resolveSafeNextPath(raw, resolveSignupPath(role));
}

function buildRelativePath(path: string, params: Record<string, string | null | undefined>) {
  const searchParams = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      searchParams.set(key, value);
    }
  });

  const query = searchParams.toString();
  return query ? `${path}?${query}` : path;
}

function getEmailDomain(email: string) {
  return email.includes("@") ? email.split("@")[1] : null;
}

async function getRequestOrigin() {
  const headerStore = await headers();
  const origin = headerStore.get("origin");
  if (origin) {
    return origin;
  }

  const host = headerStore.get("x-forwarded-host") || headerStore.get("host");
  if (!host) {
    return null;
  }

  const protocol = headerStore.get("x-forwarded-proto") || (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${protocol}://${host}`;
}

function buildConfirmationRedirectUrl(nextPath: string) {
  return buildAuthCallbackRedirectUrl({
    appUrl: env.appUrl,
    deploymentTarget: getDeploymentTarget(),
    dedicatedStagingIdentityVerified: isDedicatedStagingIdentity({
      ...process.env,
      TSE_BUILD_NETLIFY_SITE_ID: process.env.TSE_BUILD_NETLIFY_SITE_ID,
      NEXT_PUBLIC_APP_URL: env.appUrl,
      NEXT_PUBLIC_SUPABASE_URL: env.supabaseUrl,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: env.supabaseAnonKey
    }, getDeploymentTarget()),
    nextPath
  });
}


async function getMutationClient() {
  return (createAdminSupabaseClient() ?? await createServerSupabaseClient()) as SupabaseClient<Database>;
}

function getTrustedRoleMutationClient() {
  const client = createAdminSupabaseClient();
  if (!client) {
    throw new Error(TRUSTED_PROFILE_ROLE_ASSIGNMENT_ERROR);
  }

  return client as SupabaseClient<Database>;
}

async function getUserProfileMutationClient(role: UserRole | null) {
  return role ? getTrustedRoleMutationClient() : await getMutationClient();
}

export async function loginAction(formData: FormData) {
  const email = normalizeAuthEmail(formData.get("email"));
  const password = String(formData.get("password") || "");
  const redirectTo = String(formData.get("redirectTo") || "").trim();
  const authMode = resolveAuthMode({ hasSupabaseEnv, demoMode: env.demoMode });

  if (!isValidAuthEmail(email) || !password || password.length > 1024) {
    redirect("/login?error=Enter%20your%20email%20and%20password.");
  }

  if (authMode === "supabase") {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await authAttempt(() => supabase.auth.signInWithPassword({ email, password }));
    if (error || !data?.user) {
      redirect(buildRelativePath("/login", { error: LOGIN_FAILED_MESSAGE, redirectTo: resolveSafeNextPath(redirectTo, "") }));
    }

    const authUser = data.user;
    let account: Pick<SessionUser, "role" | "onboardingComplete">;
    try {
      const client = await getMutationClient();
      let profile = await selectUserProfileCompat(client, authUser.id);
      if (profile.error) throw profile.error;
      if (!profile.data) {
        // A concurrent login may have created the profile. Use the existing
        // insert-only reconciliation for this recovery path.
        await ensureAppUser({
          id: authUser.id,
          email,
          role: null,
          fullName: String(authUser.user_metadata?.full_name || email.split("@")[0].replace(/[._-]/g, " "))
        });
        profile = await selectUserProfileCompat(client, authUser.id);
        if (profile.error) throw profile.error;
      }

      const role = parseRole(profile.data?.role);
      account = { role, onboardingComplete: await resolveStoredOnboardingCompletion(client, authUser.id, role, profile.data) };
    } catch {
      redirect(buildRelativePath("/login", { error: AUTH_UNAVAILABLE_MESSAGE }));
    }
    redirect(resolvePostLoginRedirect(account, redirectTo));
  }

  if (authMode === "misconfigured") {
    redirect(buildRelativePath("/login", { error: getMissingLoginAccountMessage(authMode) }));
  }

  const directoryUser = await getDemoDirectoryUserByEmail(email);
  if (!directoryUser) {
    redirect(buildRelativePath("/login", { error: DEMO_ACCOUNT_NOT_FOUND_MESSAGE }));
  }

  const sessionUser = await toSessionUser(directoryUser);
  await setDemoSession(sessionUser);
  redirect(resolvePostLoginRedirect(sessionUser, redirectTo));
}

export async function signupAction(formData: FormData) {
  const email = normalizeAuthEmail(formData.get("email"));
  const password = String(formData.get("password") || "");
  const fullName = String(formData.get("fullName") || "").trim();
  const role = parseSignupRole(formData.get("role"));
  const now = new Date().toISOString();
  const signupPath = resolveSignupReturnPath(formData, role);
  const authMode = resolveAuthMode({ hasSupabaseEnv, demoMode: env.demoMode });

  if (!isValidAuthEmail(email) || !password || !fullName || fullName.length > 160 || (formData.get("role") && !role)) {
    redirect(`${signupPath}?error=${encodeURIComponent("Complete all required fields to create your account.")}`);
  }

  if (!isValidNewPassword(password)) redirect(buildRelativePath(signupPath, { error: PASSWORD_REQUIREMENTS_MESSAGE }));

  if (authMode === "supabase") {
    if (role && !createAdminSupabaseClient()) {
      redirect(`${signupPath}?error=${encodeURIComponent(TRUSTED_PROFILE_ROLE_ASSIGNMENT_ERROR)}`);
    }

    const supabase = await createServerSupabaseClient();
    let registrationOpen=false;
    try { const gate=await supabase.rpc("sec_registration_open");registrationOpen=!gate.error&&gate.data===true; }catch{/* Registration fails closed if emergency controls cannot be verified. */}
    if(!registrationOpen)redirect(buildRelativePath(signupPath,{error:AUTH_UNAVAILABLE_MESSAGE}));
    const { data, error } = await authAttempt(() => supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: buildConfirmationRedirectUrl("/onboarding"),
        data: {
          full_name: fullName
        }
      }
    }));
    if (error && !isDuplicateSignup(error)) {
      redirect(buildRelativePath(signupPath, { error: safeAuthError(error) }));
    }
    // Supabase may return an obfuscated user for an existing email. Never sign in,
    // persist a role/profile, or emit signup analytics for that response.
    const created = !error && data?.user && data.user.identities && data.user.identities.length > 0;
    const sessionUser = created && data?.session && data.session.user.id === data.user?.id ? data.session.user : null;
    if (created && data?.user) {
      try {
        await ensureAppUser({
          id: data.user.id, email, role, fullName,
          onboardingStartedAt: role ? now : null, onboardingCompletedAt: null,
          onboardingStep: role ? "basics" : null, onboardingData: {}
        });
        if (formData.get("analyticsConsent") === "analytics-optional-v1") {
          try { await createAdminSupabaseClient()?.rpc("analytics_signup_consent", { p_user: data.user.id, p_notice: "analytics-optional-v1", p_confirmation: !sessionUser }).abortSignal(AbortSignal.timeout(1500)); } catch { /* Optional consent cannot change signup outcome. */ }
        }
        await capturePersistedSignup(data.user.id, !sessionUser);
      } catch {
        // Auth creation may have committed. Do not retry signup or report a false
        // failure. Confirmation/login reconciles the identity; role selection can resume.
        reportOperationalEvent("signup_profile_recovery_pending", "Signup can resume after email confirmation.");
      }
    }
    if (!sessionUser) {
      redirect(buildRelativePath(signupPath, { success: SIGNUP_CHECK_EMAIL_MESSAGE, email, confirmation: "required" }));
    }

    redirect("/onboarding");
  }

  if (authMode === "misconfigured") {
    redirect(buildRelativePath(signupPath, { error: SUPABASE_AUTH_NOT_CONFIGURED_MESSAGE }));
  }

  if (await getDemoDirectoryUserByEmail(email)) {
    redirect(`${signupPath}?error=${encodeURIComponent("An account with that email already exists. Try logging in.")}`);
  }

  const demoUser = {
    id: `demo-${role || "user"}-${crypto.randomUUID().slice(0, 8)}`,
    email,
    role,
    fullName,
    avatarPath: null,
    avatarUrl: null,
    onboardingStep: role ? "basics" : null,
    onboardingStartedAt: role ? now : null,
    onboardingCompletedAt: null,
    onboardingData: {}
  } satisfies Parameters<typeof upsertDemoDirectoryUser>[0];

  await upsertDemoDirectoryUser(demoUser);
  const sessionUser = await toSessionUser(demoUser);
  await setDemoSession(sessionUser);
  redirect("/onboarding");
}

export async function selectOnboardingRoleAction(formData: FormData) {
  const user = await getSessionUser();
  if (!user) {
    redirect("/login");
  }

  if (user.role === "admin") {
    redirect("/dashboard/admin");
  }

  if (user.role) redirect(resolvePostLoginRedirect(user));

  const role = parseSignupRole(formData.get("role"));
  if (role !== "artist" && role !== "buyer") {
    redirect("/onboarding?error=Choose%20whether%20you%E2%80%99re%20joining%20as%20an%20artist%20or%20buyer.");
  }

  const now = new Date().toISOString();

  if (hasSupabaseEnv && !env.demoMode) {
    await ensureAppUser({ id: user.id, email: user.email, fullName: user.fullName, role: null });
    const client = getTrustedRoleMutationClient();
    const { data, error } = await client.from("user_profiles").update({
      role, onboarding_started_at: user.onboardingStartedAt || now,
      onboarding_step: "basics", onboarding_completed_at: null
    }).eq("id", user.id).is("role", null).select("role").maybeSingle();
    if (error) redirect("/onboarding?error=Account%20setup%20is%20temporarily%20unavailable.%20Please%20retry.");
    if (!data) {
      const roleNow = await resolvePersistedRole(user.id);
      redirect(resolveRoleRedirect(roleNow));
    }
  } else {
    await upsertDemoDirectoryUser({
      id: user.id,
      email: user.email,
      role,
      fullName: user.fullName,
      avatarPath: user.avatarPath || null,
      avatarUrl: user.avatarUrl || null,
      onboardingStep: "basics",
      onboardingStartedAt: user.onboardingStartedAt || now,
      onboardingCompletedAt: null,
      onboardingData: user.onboardingData || {}
    });

    await setDemoSession({
      ...user,
      role,
      onboardingStep: "basics",
      onboardingStartedAt: user.onboardingStartedAt || now,
      onboardingCompletedAt: null,
      onboardingComplete: false
    });
  }

  redirect(resolveOnboardingPath(role));
}

async function clearAuthenticationSession() {
  let providerFailed = false;
  if (hasSupabaseEnv && !env.demoMode) {
    const result = await authAttempt(async () => (await createServerSupabaseClient()).auth.signOut({ scope: "global" }));
    providerFailed = Boolean(result.error);
  }
  await clearAccountCookies();
  return providerFailed;
}

export async function logoutAction() {
  const providerFailed = await clearAuthenticationSession();
  redirect(providerFailed ? "/login?success=Signed%20out%20on%20this%20device.%20Other%20sessions%20could%20not%20be%20confirmed%20signed%20out." : "/");
}

export async function forgotPasswordAction(
  _previousState: ForgotPasswordActionState,
  formData: FormData
): Promise<ForgotPasswordActionState> {
  const email = normalizeAuthEmail(formData.get("email"));
  const emailDomain = getEmailDomain(email);
  const authMode = resolveAuthMode({ hasSupabaseEnv, demoMode: env.demoMode });

  reportOperationalEvent("forgot_password_action_entered", "Forgot password action entered.", {
    emailDomain,
    demoMode: env.demoMode,
    hasSupabaseEnv,
    authMode
  });

  if (!isValidAuthEmail(email)) {
    return {
      status: "error",
      message: "Enter the email address for the account you want to recover."
    };
  }

  try {
    const redirectTo = buildPasswordResetRedirectUrl({
      configuredAppUrl: env.configuredAppUrl,
      requestOrigin: await getRequestOrigin(),
      deploymentTarget: getDeploymentTarget()
    });

    reportOperationalEvent("forgot_password_requested", "Password reset email requested.", {
      emailDomain,
      redirectTo,
      appUrlHost: new URL(redirectTo).host,
      demoMode: env.demoMode,
      hasSupabaseEnv,
      authMode,
      resetPasswordForEmailCalled: false
    });

    return await requestPasswordResetEmail({
      authMode,
      email,
      emailDomain,
      redirectTo,
      supabase: authMode === "supabase" ? await createServerSupabaseClient() : undefined,
      logEvent: reportOperationalEvent,
      logError: reportOperationalError
    });
  } catch (error) {
    unstable_rethrow(error);

    reportOperationalError("forgot_password_request_failed", new Error("Password recovery request failed."), {
      emailDomain,
      demoMode: env.demoMode,
      hasSupabaseEnv
    });

    const safeMessage = FORGOT_PASSWORD_UNAVAILABLE_MESSAGE;

    return {
      status: "error",
      message: safeMessage,
      email
    };
  }
}

export async function resendSignupConfirmationAction(formData: FormData) {
  const email = normalizeAuthEmail(formData.get("email"));
  const returnTo = String(formData.get("returnTo") || "/signup").trim();
  const safeReturnTo = resolveSafeNextPath(returnTo, "/signup");
  const authMode = resolveAuthMode({ hasSupabaseEnv, demoMode: env.demoMode });

  if (!isValidAuthEmail(email)) {
    redirect(
      buildRelativePath(safeReturnTo, {
        error: "Enter the email address you used for signup so we can resend the confirmation link."
      })
    );
  }

  if (authMode === "supabase") {
    const supabase = await createServerSupabaseClient();
    const { error } = await authAttempt(() => supabase.auth.resend({
      type: "signup",
      email,
      options: {
        emailRedirectTo: buildConfirmationRedirectUrl("/onboarding")
      }
    }));

    if (error) reportOperationalEvent("confirmation_request_unconfirmed", "Confirmation delivery could not be confirmed.");
  } else if (authMode === "misconfigured") {
    redirect(
      buildRelativePath(safeReturnTo, {
        error: SUPABASE_AUTH_NOT_CONFIGURED_MESSAGE,
        email,
        confirmation: "required"
      })
    );
  }

  redirect(
    buildRelativePath(safeReturnTo, {
      success: "If this account needs confirmation, a fresh link will arrive shortly. Use the latest email, or log in if already confirmed.",
      email,
      confirmation: "required"
    })
  );
}

export async function updatePasswordAction(formData: FormData) {
  if ((await headers()).get("origin") !== new URL(env.appUrl).origin) redirect("/forgot-password");
  const password = String(formData.get("password") || "");
  const confirmPassword = String(formData.get("confirmPassword") || "");
  const authMode = resolveAuthMode({ hasSupabaseEnv, demoMode: env.demoMode });

  if (!password || password !== confirmPassword) {
    redirect("/reset-password?error=Passwords%20must%20match.");
  }

  if (!isValidNewPassword(password)) redirect(buildRelativePath("/reset-password", { error: PASSWORD_REQUIREMENTS_MESSAGE }));

  if (authMode === "supabase") {
    const supabase = await createServerSupabaseClient();
    const verified = await authAttempt(() => supabase.auth.getUser());
    if (verified.error || !verified.data?.user) redirect(buildRelativePath("/forgot-password", { error: RESET_PASSWORD_SESSION_MISSING_MESSAGE }));
    const sessionResult = await authAttempt(() => supabase.auth.getSession());
    const session = sessionResult.data?.session;
    const sessionError = sessionResult.error;

    reportOperationalEvent("reset_password_session_checked", "Checked Supabase recovery session before password update.", {
      hasSession: Boolean(session),
      hasUser: Boolean(session?.user),
      sessionErrorCode: sessionError?.code || null,
    });

    if (sessionError || !canUpdatePasswordWithSession(Boolean(session))) {
      if (sessionError) {
        reportOperationalError("reset_password_session_check_failed", new Error("Recovery session could not be confirmed."), {
          hasSession: Boolean(session),
          sessionErrorCode: sessionError.code || null,
        });
      }

      redirect(buildRelativePath("/forgot-password", { error: RESET_PASSWORD_SESSION_MISSING_MESSAGE }));
    }

    let currentRole;
    try { currentRole = await resolvePersistedRole(verified.data.user.id); }
    catch { redirect(buildRelativePath("/reset-password", { error: AUTH_UNAVAILABLE_MESSAGE })); }
    if ((currentRole === "admin" || verified.data.user.factors?.some(f => f.status === "verified")) && !(await hasPrivilegedAssurance(supabase))) redirect("/account/security?mfa=required&next=/reset-password");
    if (!(await consumeRecoveryGrant(supabase))) redirect(buildRelativePath("/forgot-password", { error: RESET_PASSWORD_SESSION_MISSING_MESSAGE }));
    const { error } = await authAttempt(() => supabase.auth.updateUser({ password }));
    if (error) {
      reportOperationalError("reset_password_update_failed", new Error("Password update failed."), {
        hasSession: Boolean(session),
        supabaseErrorCode: error.code || null
      });
      redirect(buildRelativePath("/reset-password", { error: safeAuthError(error) }));
    }

    reportOperationalEvent("reset_password_update_succeeded", "Supabase password update succeeded.", {
      hasSession: Boolean(session),
      hasUser: Boolean(session?.user)
    });
  } else if (authMode === "misconfigured") {
    redirect(buildRelativePath("/reset-password", { error: SUPABASE_AUTH_NOT_CONFIGURED_MESSAGE }));
  }

  if (authMode === "supabase") {
    const providerFailed = await clearAuthenticationSession();
    if (providerFailed) redirect("/login?success=Password%20updated.%20Signed%20out%20on%20this%20device.%20Other%20sessions%20could%20not%20be%20confirmed%20signed%20out.");
  }
  redirect("/login?success=Password%20updated.%20You%20can%20sign%20in%20now.");
}

export async function saveArtistOnboardingStepAction(formData: FormData) {
  const user = await requireAuthenticatedUser("artist");
  await captureForUser(user.id, "onboarding_started", {}, `onboarding_started:${user.id}`);
  const step = String(formData.get("step") || "");
  let nextPath = "/onboarding/artist";
  let uploadedAvatarPath: string | null = null;
  let avatarReferenceWriteStarted = false;

  try {
    const expectedVersion = hasSupabaseEnv && !env.demoMode ? parseArtistOnboardingVersion(formData.get("onboardingVersion")) : user.onboardingUpdatedAt;
    assertArtistStepTransition(step, user.onboardingStep, Boolean(user.onboardingCompletedAt));
    if (step === "basics") {
      const data = parseArtistBasics(formData);
      const uploadedAvatar = await uploadArtistAvatarIfPresent(user.id, formData);
      uploadedAvatarPath = uploadedAvatar?.path || null;
      const avatarPath = uploadedAvatar?.path || user.avatarPath || null;
      const avatarUrl = uploadedAvatar?.publicUrl || user.avatarUrl || null;
      const payload = {
        ...user.onboardingData,
        fullName: data.fullName,
        artistName: data.artistName,
        avatarPath,
        avatarUrl
      };
      await persistArtistOnboarding({
        user: { ...user, onboardingUpdatedAt: expectedVersion },
        step,
        privateData: parseArtistIdentity(formData),
        removeAvatar: formData.get("removeAvatar") === "on",
        nextStep: getNextArtistStep("basics"),
        avatar: uploadedAvatar || undefined,
        beforeUserProfileWrite: uploadedAvatar ? (started = true) => { avatarReferenceWriteStarted = started; } : undefined,
        payload,
        userUpdates: {
          full_name: data.fullName,
          ...getStoredAvatarFields({
            avatarPath,
            avatarUrl
          })
        },
        profileUpdates: {
          artist_name: data.artistName
        }
      });
      nextPath = "/onboarding/artist?step=profile";
      if ((uploadedAvatar?.path || formData.get("removeAvatar") === "on") && user.avatarPath && user.avatarPath !== uploadedAvatar?.path) {
        try {
          await deleteOwnAvatar(user.avatarPath);
        } catch {
          reportOperationalEvent("avatar_cleanup_pending", "An avatar object was retained for later cleanup.", { userId: user.id });
          nextPath += "&cleanup=pending";
        }
      }
    } else if (step === "profile") {
      const data = parseArtistProfile(formData);
      const payload = {
        ...user.onboardingData,
        bio: data.bio,
        location: data.location,
        website: data.website,
        instagram: data.instagram,
        spotify: data.spotify,
        youtube: data.youtube
      };
      await persistArtistOnboarding({
        user: { ...user, onboardingUpdatedAt: expectedVersion },
        step,
        nextStep: getNextArtistStep("profile"),
        payload,
        profileUpdates: {
          bio: data.bio,
          location: data.location,
          website: data.website === undefined ? undefined : data.website || null,
          instagram_url: data.instagram === undefined ? undefined : data.instagram || null,
          spotify_url: data.spotify === undefined ? undefined : data.spotify || null,
          youtube_url: data.youtube === undefined ? undefined : data.youtube || null,
          social_links: buildArtistSocialLinks(data.instagram, data.spotify, data.youtube)
        }
      });
      nextPath = "/onboarding/artist?step=licensing";
    } else if (step === "licensing") {
      const data = parseArtistLicensing(formData);
      const payload = {
        ...user.onboardingData,
        payoutEmail: data.payoutEmail,
        defaultLicensingPreferences: data.defaultLicensingPreferences
      };
      await persistArtistOnboarding({
        user: { ...user, onboardingUpdatedAt: expectedVersion },
        step,
        privateData: parseArtistDeclarations(formData),
        noticeVersion: String(formData.get("noticeVersion") || ""),
        acceptNotice: formData.get("acceptNotice") === "on",
        nextStep: getNextArtistStep("licensing"),
        payload,
        profileUpdates: {
          payout_email: data.payoutEmail,
          default_licensing_preferences: data.defaultLicensingPreferences === undefined ? undefined : data.defaultLicensingPreferences || null
        }
      });
      nextPath = "/onboarding/artist?step=first-track";
    } else {
      const data = parseArtistFirstTrack(formData);
      await persistArtistOnboarding({
        user: { ...user, onboardingUpdatedAt: expectedVersion },
        step,
        nextStep: getNextArtistStep("first-track"),
        payload: {
          ...user.onboardingData,
          firstTrackChoice: data.firstTrackChoice
        }
      });
      nextPath = "/onboarding/artist?step=complete";
    }
  } catch (error) {
    unstable_rethrow(error);
    if (uploadedAvatarPath && uploadedAvatarPath !== user.avatarPath) {
      // A failed response does not prove that the reference write rolled back.
      // Only compensate an upload before that write has even been dispatched.
      if (!avatarReferenceWriteStarted) {
        try {
          await deleteOwnAvatar(uploadedAvatarPath);
        } catch {
          reportOperationalEvent("avatar_cleanup_pending", "An avatar object was retained for later cleanup.", { userId: user.id });
        }
      } else {
        reportOperationalEvent("avatar_save_outcome_uncertain", "Avatar reference write outcome is uncertain; uploaded object retained.", { userId: user.id });
      }
    }
    await captureForUser(user.id, "funnel_step_failed", { step: "onboarding", error_code: error instanceof ZodError ? "validation" : "save_failed", retryable: !(error instanceof ZodError) });
    reportOperationalError("artist_onboarding_save_failed", new Error("Artist onboarding could not be saved."), {
      step: ["basics", "profile", "licensing", "first-track"].includes(step) ? step : "unsupported"
    });
    redirect(`/onboarding/artist?step=${encodeURIComponent(step)}&error=${encodeURIComponent(getArtistSaveErrorMessage(error))}`);
  }

  if (formData.get("intent") === "pause") nextPath = "/onboarding/artist?saved=1";
  redirect(nextPath);
}

export async function finishArtistOnboardingAction(formData: FormData) {
  const user = await requireAuthenticatedUser("artist");
  const destination = String(formData.get("destination") || "dashboard") === "submit" ? "/artist/submit" : "/artist/dashboard?setup=complete";
  try {
    const expectedVersion = hasSupabaseEnv && !env.demoMode ? parseArtistOnboardingVersion(formData.get("onboardingVersion")) : user.onboardingUpdatedAt;
    if (!user.onboardingCompletedAt) {
      if (user.onboardingStep !== "complete") throw new Error("Finish each onboarding step before completing setup.");
      const state = await getArtistOnboardingState(user);
      validateArtistCompletion({ ...state.values, firstTrackChoice: user.onboardingData?.firstTrackChoice });
    }
    await finalizeArtistOnboarding({ ...user, onboardingUpdatedAt: expectedVersion });
  } catch (error) {
    unstable_rethrow(error);
    redirect(`/onboarding/artist?error=${encodeURIComponent(getArtistSaveErrorMessage(error))}`);
  }
  await captureForUser(user.id, "onboarding_completed", {}, `onboarding_completed:${user.id}`);
  redirect(destination);
}


export async function saveArtistProfileAction(formData: FormData) {
  const user = await requireAuthenticatedUser("artist");
  let uploaded: { path: string; publicUrl: string | null } | null = null;
  let uncertain = false;
  try {
    if (!hasSupabaseEnv || env.demoMode) throw new Error("Profile editing requires configured authentication.");
    await requireActiveArtistAccount(user.id);
    const expected = parseArtistOnboardingVersion(formData.get("onboardingVersion"));
    const basics = parseArtistBasics(formData), profile = parseArtistProfile(formData);
    const identity = parseArtistIdentity(formData);
    uploaded = await uploadArtistAvatarIfPresent(user.id, formData);
    const client = getTrustedRoleMutationClient(); uncertain = true;
    const { error } = await client.rpc("save_completed_artist_account", {
      p_actor: user.id, p_expected: expected, p_scope: "profile",
      p_public: { ...basics, ...profile } as import("@/types/database").Json,
      p_private: { identity } as import("@/types/database").Json,
      p_avatar: uploaded?.path || null, p_remove_avatar: formData.get("removeAvatar") === "on",
      p_notice_version: String(formData.get("noticeVersion") || ""), p_accept: formData.get("acceptNotice") === "on"
    });
    if (error) { if (["22023", "42501", "PT409"].includes(error.code)) uncertain = false; throw error; }
    if (user.avatarPath && (uploaded?.path || formData.get("removeAvatar") === "on")) {
      try { await deleteOwnAvatar(user.avatarPath); } catch { reportOperationalEvent("avatar_cleanup_pending", "Previous image retained for cleanup.", { userId: user.id }); }
    }
  } catch (error) {
    unstable_rethrow(error);
    if (uploaded && !uncertain) { try { await deleteOwnAvatar(uploaded.path); } catch { /* Retain private cleanup evidence, never delete an uncertain active reference. */ } }
    redirect("/artist/profile?error=" + encodeURIComponent(getArtistSaveErrorMessage(error)));
  }
  redirect("/artist/profile?saved=1");
}

export async function saveArtistAccountRightsAction(formData: FormData) {
  const user = await requireAuthenticatedUser("artist");
  try {
    await requireActiveArtistAccount(user.id);
    const expected = parseArtistOnboardingVersion(formData.get("onboardingVersion"));
    if (formData.getAll("collaboratorName").length !== formData.getAll("collaboratorRole").length) {
      throw { code: "22023" };
    }
    const declarations = parseArtistDeclarations(formData);
    const defaultLicensingPreferences = artistLicensingSchema.shape.defaultLicensingPreferences
      .parse(formData.get("defaultLicensingPreferences"));
    const { error } = await getTrustedRoleMutationClient().rpc("save_completed_artist_account", {
      p_actor: user.id, p_expected: expected, p_scope: "rights",
      p_public: { defaultLicensingPreferences },
      p_private: { declarations }
    });
    if (error) throw error;
  } catch (error) {
    unstable_rethrow(error);
    const code = (error as { code?: string } | null)?.code;
    const message = code === "PT409" ? "Your account changed. Reload before saving again."
      : code === "22023" || error instanceof ZodError ? "Review the account rights fields and try again."
      : "We could not save account rights. Reload to check your saved changes before trying again.";
    redirect("/artist/rights-holders?error=" + encodeURIComponent(message));
  }
  redirect("/artist/rights-holders?saved=1");
}

export async function saveBuyerOnboardingStepAction(formData: FormData) {
  const user = await requireAuthenticatedUser("buyer");
  await captureForUser(user.id, "onboarding_started", {}, `onboarding_started:${user.id}`);
  const step = String(formData.get("step") || "basics");
  let nextPath = "/onboarding/buyer";

  try {
    if (step === "basics") {
      const data = parseBuyerBasics(formData);
      await persistBuyerOnboarding({
        user,
        nextStep: getNextBuyerStep("basics"),
        payload: {
          ...user.onboardingData,
          fullName: data.fullName,
          companyName: data.companyName
        },
        userUpdates: {
          full_name: data.fullName
        },
        profileUpdates: {
          company_name: data.companyName
        },
        requireBuyerProfileRecord: false
      });
      nextPath = "/onboarding/buyer?step=profile";
    } else if (step === "profile") {
      const data = parseBuyerProfile(formData);
      await persistBuyerOnboarding({
        user,
        nextStep: getNextBuyerStep("profile"),
        payload: {
          ...user.onboardingData,
          buyerType: data.buyerType,
          industryType: data.industryType,
          billingEmail: data.billingEmail
        },
        profileUpdates: {
          buyer_type: data.buyerType,
          industry_type: data.industryType,
          billing_email: data.billingEmail
        },
        requireBuyerProfileRecord: true
      });
      nextPath = "/onboarding/buyer?step=interests";
    } else {
      const data = parseBuyerInterests(formData);
      await persistBuyerOnboarding({
        user,
        nextStep: getNextBuyerStep("interests"),
        payload: {
          ...user.onboardingData,
          genres: data.genres,
          moods: data.moods,
          intendedUse: data.intendedUse
        },
        profileUpdates: {
          music_preferences: {
            genres: data.genres,
            moods: data.moods,
            intended_use: data.intendedUse || ""
          }
        },
        requireBuyerProfileRecord: true
      });
      nextPath = "/onboarding/buyer?step=complete";
    }
  } catch (error) {
    await captureForUser(user.id, "funnel_step_failed", { step: "onboarding", error_code: "save_failed", retryable: true });
    reportOperationalError("buyer_onboarding_save_failed", error, {
      userId: user.id,
      step
    });
    redirect(`/onboarding/buyer?step=${encodeURIComponent(step)}&error=${encodeURIComponent(getOnboardingStepErrorMessage(error))}`);
  }

  redirect(nextPath);
}

export async function finishBuyerOnboardingAction(formData: FormData) {
  const user = await requireAuthenticatedUser("buyer");
  const destination = String(formData.get("destination") || "catalog") === "catalog" ? "/buyer/catalog" : "/dashboard/buyer";
  await finalizeOnboarding(user, "complete");
  await captureForUser(user.id, "onboarding_completed", {}, `onboarding_completed:${user.id}`);
  redirect(destination);
}

async function ensureAppUser(user: {
  id: string;
  email: string;
  role: UserRole | null;
  fullName: string;
  avatarPath?: string | null;
  avatarUrl?: string | null;
  onboardingStep?: string | null;
  onboardingStartedAt?: string | null;
  onboardingCompletedAt?: string | null;
  onboardingData?: Record<string, unknown>;
}) {
  const lookupClient = await getMutationClient();
  await reconcileAppUserProfile({
    user,
    lookup: (userId: string) => selectUserProfileCompat(lookupClient, userId),
    getClient: getUserProfileMutationClient
  });
}

async function requireAuthenticatedUser(role: "artist" | "buyer"): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) {
    redirect("/login");
  }

  if (user.role !== role) {
    redirect(resolveRoleRedirect(user.role));
  }

  return user;
}

async function persistArtistOnboarding({
  user,
  step,
  avatar,
  nextStep,
  payload,
  userUpdates,
  profileUpdates,
  beforeUserProfileWrite,
  privateData = {}, removeAvatar = false, noticeVersion, acceptNotice = false
}: {
  user: SessionUser;
  step: string;
  avatar?: { path: string; publicUrl: string | null };
  nextStep: string;
  payload: Record<string, unknown>;
  userUpdates?: Record<string, unknown>;
  profileUpdates?: Record<string, unknown>;
  beforeUserProfileWrite?: (started?: boolean) => void;
  privateData?: Record<string, unknown>; removeAvatar?: boolean; noticeVersion?: string; acceptNotice?: boolean;
}) {
  const now = new Date().toISOString();

  if (hasSupabaseEnv && !env.demoMode) {
    const client = await getUserProfileMutationClient(user.role);
    if (!user.onboardingUpdatedAt) throw new Error("Reload onboarding before saving this step.");
    const fields: Record<string, string[]> = {
      basics: ["fullName", "artistName"], profile: ["bio", "location", "website", "instagram", "spotify", "youtube"],
      licensing: ["payoutEmail", "defaultLicensingPreferences"], "first-track": ["firstTrackChoice"]
    };
    const data = Object.fromEntries((fields[step] || []).filter((key) => payload[key] !== undefined).map((key) => [key, payload[key]]));
    beforeUserProfileWrite?.();
    const { error } = await client.rpc("save_artist_account_step", {
      p_actor: user.id, p_expected: user.onboardingUpdatedAt,
      p_step: step, p_public: data as import("@/types/database").Json,
      p_private: privateData as import("@/types/database").Json,
      p_avatar: avatar?.path || null, p_remove_avatar: removeAvatar,
      p_notice_version: noticeVersion || null, p_accept: acceptNotice
    });
    if (error) {
      // PostgreSQL validation/conflict failures prove rollback; transport failures do not.
      if (["22023", "42501", "PT409"].includes(error.code)) beforeUserProfileWrite?.(false);
      throw error;
    }
    return;
  }

  if (Object.keys(privateData).length) throw new Error("Private artist preparation requires configured authentication.");
  const savedNextStep = getArtistStepIndex(user.onboardingStep) > getArtistStepIndex(nextStep) ? user.onboardingStep || nextStep : nextStep;
  await upsertDemoDirectoryUser({
    id: user.id,
    email: user.email,
    role: user.role,
    fullName: String(payload.fullName || user.fullName),
    avatarPath: String(payload.avatarPath || user.avatarPath || "") || null,
    avatarUrl: String(payload.avatarUrl || user.avatarUrl || "") || null,
    onboardingStep: savedNextStep,
    onboardingStartedAt: user.onboardingStartedAt || now,
    onboardingCompletedAt: null,
    onboardingData: payload
  });

  if (profileUpdates) {
    await upsertDemoArtistProfile(
      user.id,
      buildArtistProfileUpsert({
        userId: user.id,
        onboardingPayload: payload,
        profileUpdates,
        existingProfile: await getDemoArtistProfileSnapshot(user.id)
      }) as Parameters<typeof upsertDemoArtistProfile>[1]
    );
  }

  await setDemoSession({
    ...user,
    fullName: String(payload.fullName || user.fullName),
    avatarPath: String(payload.avatarPath || user.avatarPath || "") || null,
    avatarUrl: String(payload.avatarUrl || user.avatarUrl || "") || null,
    onboardingStep: savedNextStep,
    onboardingStartedAt: user.onboardingStartedAt || now,
    onboardingCompletedAt: null,
    onboardingData: payload,
    onboardingComplete: false
  });
}

async function persistBuyerOnboarding({
  user,
  nextStep,
  payload,
  userUpdates,
  profileUpdates,
  requireBuyerProfileRecord = false
}: {
  user: SessionUser;
  nextStep: string;
  payload: Record<string, unknown>;
  userUpdates?: Record<string, unknown>;
  profileUpdates?: Record<string, unknown>;
  requireBuyerProfileRecord?: boolean;
}) {
  const now = new Date().toISOString();

  if (hasSupabaseEnv && !env.demoMode) {
    const client = await getUserProfileMutationClient(user.role);
    const { error: userError } = await upsertUserProfileCompat(
      client,
      {
        id: user.id,
        email: user.email,
        role: user.role,
        full_name: String(payload.fullName || user.fullName),
        ...getStoredAvatarFields({
          avatarPath: user.avatarPath || null,
          avatarUrl: user.avatarUrl || null
        }),
        onboarding_started_at: user.onboardingStartedAt || now,
        onboarding_completed_at: null,
        onboarding_step: nextStep,
        onboarding_payload: Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "payoutEmail")),
        ...(userUpdates || {})
      } as Database["public"]["Tables"]["user_profiles"]["Insert"]
    );

    if (userError) {
      throw userError;
    }

    if (profileUpdates || requireBuyerProfileRecord) {
      const existingProfileResult = await client.from("buyer_profiles").select("*").eq("user_id", user.id).maybeSingle();
      if (existingProfileResult.error) {
        throw existingProfileResult.error;
      }

      const buyerProfileWrite = buildBuyerProfileUpsert({
        userId: user.id,
        onboardingPayload: payload,
        profileUpdates,
        existingProfile: existingProfileResult.data
      });

      if (buyerProfileWrite.upsert) {
        const { error: profileError } = await client.from("buyer_profiles").upsert(
          buyerProfileWrite.upsert as Database["public"]["Tables"]["buyer_profiles"]["Insert"],
          { onConflict: "user_id" }
        );

        if (profileError) {
          throw profileError;
        }
      } else if (requireBuyerProfileRecord) {
        throw new Error(
          `Buyer onboarding is missing required profile fields: ${buyerProfileWrite.missingRequiredFields.join(", ")}`
        );
      }
    }

    return;
  }

  await upsertDemoDirectoryUser({
    id: user.id,
    email: user.email,
    role: user.role,
    fullName: String(payload.fullName || user.fullName),
    avatarPath: user.avatarPath || null,
    avatarUrl: user.avatarUrl || null,
    onboardingStep: nextStep,
    onboardingStartedAt: user.onboardingStartedAt || now,
    onboardingCompletedAt: null,
    onboardingData: payload
  });

  if (profileUpdates || requireBuyerProfileRecord) {
    const buyerProfileWrite = buildBuyerProfileUpsert({
      userId: user.id,
      onboardingPayload: payload,
      profileUpdates,
      existingProfile: await getDemoBuyerProfileSnapshot(user.id)
    });

    if (buyerProfileWrite.upsert) {
      await upsertDemoBuyerProfile(user.id, buyerProfileWrite.upsert as Parameters<typeof upsertDemoBuyerProfile>[1]);
    } else if (requireBuyerProfileRecord) {
      throw new Error(`Buyer onboarding is missing required profile fields: ${buyerProfileWrite.missingRequiredFields.join(", ")}`);
    }
  }

  await setDemoSession({
    ...user,
    fullName: String(payload.fullName || user.fullName),
    avatarPath: user.avatarPath || null,
    onboardingStep: nextStep,
    onboardingStartedAt: user.onboardingStartedAt || now,
    onboardingCompletedAt: null,
    onboardingData: payload,
    onboardingComplete: false
  });
}

function getOnboardingStepErrorMessage(error: unknown) {
  if (error instanceof ZodError) {
    return error.issues[0]?.message || "Please review the highlighted fields and try again.";
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "object" && error && "message" in error && typeof error.message === "string") {
    return "We couldn't save this step. Please try again.";
  }

  return "Something went wrong. Please try again.";
}

async function getDemoBuyerProfileSnapshot(userId: string) {
  const profile = await getDemoBuyerProfile(userId);
  return profile
    ? {
        company_name: profile.company_name,
        buyer_type: profile.buyer_type,
        industry_type: profile.industry_type,
        billing_email: profile.billing_email,
        music_preferences: profile.music_preferences || {}
      }
    : null;
}

async function getDemoArtistProfileSnapshot(userId: string) {
  const profile = await getDemoArtistProfile(userId);
  return profile
    ? {
        artist_name: profile.artist_name,
        bio: profile.bio,
        location: profile.location,
        website: profile.website,
        instagram_url: profile.instagram_url,
        spotify_url: profile.spotify_url,
        youtube_url: profile.youtube_url,
        social_links: profile.social_links || {},
        payout_email: profile.payout_email,
        default_licensing_preferences: profile.default_licensing_preferences,
        verification_status: profile.verification_status
      }
    : null;
}

function getArtistSaveErrorMessage(error: unknown) {
  if (error instanceof ZodError) return getValidationErrorMessage(error);
  if (error instanceof Error && [
    "Profile image must be between 1 byte and 10MB.",
    "Choose a JPG, PNG or WebP profile image.",
    "Choose a valid, static JPG, PNG or WebP image under 10MB and 16 megapixels.",
    "Finish each onboarding step before completing setup.",
    "Reload onboarding before saving this step.",
    "Reload onboarding before completing setup.",
    "Profile editing requires configured authentication.",
    "Private artist preparation requires configured authentication."
  ].includes(error.message)) return error.message;
  const code = (error as { code?: string } | null)?.code;
  if (code === "PT409") return "Your onboarding changed. Reload before saving again.";
  if (code === "22023") return "Review the required fields and complete each step before continuing.";
  return "We could not save onboarding. Reload to check your saved progress before trying again.";
}

async function finalizeArtistOnboarding(user: SessionUser) {
  if (hasSupabaseEnv && !env.demoMode) {
    const client = await getUserProfileMutationClient(user.role);
    if (!user.onboardingUpdatedAt) throw new Error("Reload onboarding before completing setup.");
    const { error } = await client.rpc("complete_artist_onboarding_atomic", {
      p_actor_id: user.id, p_expected_updated_at: user.onboardingUpdatedAt
    });
    if (error) throw error;
    return;
  }
  await finalizeOnboarding(user, "complete");
}

async function finalizeOnboarding(user: SessionUser, nextStep: string) {
  const completedAt = new Date().toISOString();

  if (hasSupabaseEnv && !env.demoMode) {
    const client = await getUserProfileMutationClient(user.role);
    const { error } = await upsertUserProfileCompat(
      client,
      {
        id: user.id,
        email: user.email,
        role: user.role,
        full_name: user.fullName,
        ...getStoredAvatarFields({
          avatarPath: user.avatarPath || null,
          avatarUrl: user.avatarUrl || null
        }),
        onboarding_started_at: user.onboardingStartedAt || completedAt,
        onboarding_step: nextStep,
        onboarding_completed_at: completedAt,
        onboarding_payload: Object.fromEntries(Object.entries(user.onboardingData || {}).filter(([key]) => key !== "payoutEmail"))
      } as Database["public"]["Tables"]["user_profiles"]["Insert"]
    );

    if (error) {
      redirect(`${resolveOnboardingPath(user.role)}?step=complete&error=${encodeURIComponent(error.message)}`);
    }

    return;
  }

  await upsertDemoDirectoryUser({
    id: user.id,
    email: user.email,
    role: user.role,
    fullName: user.fullName,
    avatarPath: user.avatarPath || null,
    avatarUrl: user.avatarUrl || null,
    onboardingStep: nextStep,
    onboardingStartedAt: user.onboardingStartedAt || completedAt,
    onboardingCompletedAt: completedAt,
    onboardingData: user.onboardingData || {}
  });

  await setDemoSession({
    ...user,
    onboardingStep: nextStep,
    onboardingCompletedAt: completedAt,
    onboardingComplete: true
  });
}

async function uploadArtistAvatarIfPresent(userId: string, formData: FormData) {
  const file = formData.get("avatarFile");

  if (!(file instanceof File) || file.size === 0) {
    return null;
  }

  const supabase = createAdminSupabaseClient();
  if (!supabase) {
    throw new Error("Supabase service role key is required to upload artist avatars.");
  }

  const uploaded = await uploadManagedAsset({
    supabase,
    userId,
    kind: "avatar",
    file: await normalizeArtistAvatar(file)
  });

  return {
    path: uploaded.path,
    publicUrl: uploaded.publicUrl
  };
}

function buildArtistSocialLinks(instagram?: string, spotify?: string, youtube?: string) {
  const entries = Object.entries({
    instagram,
    spotify,
    youtube
  }).filter(([, value]) => value);

  return Object.fromEntries(entries);
}

function buildArtistProfileUpsert({
  userId,
  onboardingPayload,
  profileUpdates,
  existingProfile
}: {
  userId: string;
  onboardingPayload: Record<string, unknown>;
  profileUpdates?: Record<string, unknown>;
  existingProfile?: Partial<Database["public"]["Tables"]["artist_profiles"]["Row"]> | null;
}) {
  const nextArtistName =
    String(profileUpdates?.artist_name || onboardingPayload.artistName || existingProfile?.artist_name || "").trim();

  if (!nextArtistName) {
    throw new Error("Artist onboarding is missing the artist name required to persist the profile.");
  }

  return {
    user_id: userId,
    artist_name: nextArtistName,
    bio: String(profileUpdates?.bio || onboardingPayload.bio || existingProfile?.bio || ""),
    location: String(profileUpdates?.location || onboardingPayload.location || existingProfile?.location || ""),
    website: toNullableString(profileUpdates?.website !== undefined ? profileUpdates.website : onboardingPayload.website !== undefined ? onboardingPayload.website : existingProfile?.website),
    instagram_url: toNullableString(
      profileUpdates?.instagram_url !== undefined ? profileUpdates.instagram_url : onboardingPayload.instagram !== undefined ? onboardingPayload.instagram : existingProfile?.instagram_url
    ),
    spotify_url: toNullableString(profileUpdates?.spotify_url !== undefined ? profileUpdates.spotify_url : onboardingPayload.spotify !== undefined ? onboardingPayload.spotify : existingProfile?.spotify_url),
    youtube_url: toNullableString(profileUpdates?.youtube_url !== undefined ? profileUpdates.youtube_url : onboardingPayload.youtube !== undefined ? onboardingPayload.youtube : existingProfile?.youtube_url),
    social_links: {
      ...((profileUpdates?.social_links as Record<string, string> | undefined) ?? (existingProfile?.social_links as Record<string, string> | null) ?? {})
    },
    payout_email: toNullableString(
      profileUpdates?.payout_email || onboardingPayload.payoutEmail || existingProfile?.payout_email
    ),
    default_licensing_preferences: toNullableString(
      profileUpdates?.default_licensing_preferences !== undefined ? profileUpdates.default_licensing_preferences :
        onboardingPayload.defaultLicensingPreferences !== undefined ? onboardingPayload.defaultLicensingPreferences :
        existingProfile?.default_licensing_preferences
    ),
    verification_status: existingProfile?.verification_status || "unverified"
  } satisfies Database["public"]["Tables"]["artist_profiles"]["Insert"];
}

function toNullableString(value: unknown) {
  const normalized = String(value || "").trim();
  return normalized || null;
}

async function resolvePersistedRole(userId: string) {
  const client = await getMutationClient();
  const { data: userRow, error } = await selectUserProfileCompat(client, userId);
  if (error) throw new Error("Unable to verify the canonical account role.");
  return parseRole(userRow?.role);
}

function getStoredAvatarFields({
  avatarPath,
  avatarUrl
}: {
  avatarPath?: string | null;
  avatarUrl?: string | null;
}) {
  const normalizedPath = avatarPath?.trim() || null;
  const normalizedUrl = avatarUrl?.trim() || null;

  if (normalizedPath) {
    return {
      avatar_path: normalizedPath,
      avatar_url: null
    };
  }

  if (normalizedUrl && isAbsoluteAssetReference(normalizedUrl)) {
    return {
      avatar_path: null,
      avatar_url: normalizedUrl
    };
  }

  return {
    avatar_path: null,
    avatar_url: null
  };
}
