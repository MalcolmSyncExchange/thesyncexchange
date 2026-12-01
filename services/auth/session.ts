import { hasPrivilegedAssurance } from "@/services/auth/security";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { demoSessionUsers } from "@/lib/demo-data";
import { env, hasSupabaseEnv } from "@/lib/env";
import { resolvePublicStorageAssetUrl, storageBuckets } from "@/lib/storage";
import { resolveSafeNextPath } from "@/services/auth/auth-flow";
import { inferOnboardingCompletionState } from "@/services/auth/onboarding-completion";
import { getDemoDirectoryUserByEmail, getDemoDirectoryUserById, toSessionUser } from "@/services/auth/demo-store";
import { selectUserProfileCompat, type UserProfileCompatRow } from "@/services/auth/user-profiles";
import { createServerSupabaseClient } from "@/services/supabase/server";
import type { AppSupabaseClient } from "@/services/supabase/types";
import type { SessionUser, UserRole } from "@/types/models";

const SESSION_COOKIE = "sync-exchange-session";

// Shared only by server renders. Mutations and API authorization keep their own checks.
const getVerifiedRenderAccount = cache(async () => {
  const supabase = await createServerSupabaseClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return null;

  const profile = await selectUserProfileCompat(supabase, user.id);
  if (profile.error) throw new Error("Unable to verify the canonical account profile.");
  return { supabase, user, profile: profile.data };
});

export async function requireArtistRenderScope(expectedUserId: string) {
  if (!hasSupabaseEnv || env.demoMode) throw new Error("Unauthorized account scope.");
  const account = await getVerifiedRenderAccount();
  if (!account || account.user.id !== expectedUserId) throw new Error("Unauthorized account scope.");
  if (account.profile?.role !== "artist") throw new Error("artist access is required.");
  return { supabase: account.supabase };
}

const getCachedSessionUser = cache(async (): Promise<SessionUser | null> => {
  if (hasSupabaseEnv && !env.demoMode) {
    try {
      const account = await getVerifiedRenderAccount();
      if (!account?.user.email) return null;

      const { supabase, user, profile } = account;
      const email = account.user.email;
      return await getPersistedUserState(
        supabase,
        user.id,
        String(user.user_metadata?.full_name || email.split("@")[0]),
        email,
        profile
      );
    } catch {
      return null;
    }
  }

  if (!env.demoMode) {
    return null;
  }

  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE)?.value;

  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as SessionUser;
    const directoryUser = (await getDemoDirectoryUserById(parsed.id)) || (await getDemoDirectoryUserByEmail(parsed.email));
    if (directoryUser) {
      return await toSessionUser(directoryUser);
    }
    return parsed;
  } catch {
    return null;
  }
});

export async function getSessionUser(): Promise<SessionUser | null> {
  return getCachedSessionUser();
}

export async function requireSession(role?: UserRole) {
  const user = await getSessionUser();

  if (!user) {
    redirect("/login");
  }

  if (!user.role) {
    redirect("/onboarding");
  }

  if (role && user.role !== role) {
    redirect(resolveRoleRedirect(user.role));
  }

  if (user.role === "admin" && hasSupabaseEnv && !env.demoMode && !(await hasPrivilegedAssurance(await createServerSupabaseClient()))) {
    redirect("/account/security?mfa=required");
  }

  if ((user.role === "artist" || user.role === "buyer") && user.onboardingComplete !== true) {
    redirect(resolveOnboardingPath(user.role));
  }

  return user;
}

export async function requireOnboardingSession(role: "artist" | "buyer") {
  const user = await getSessionUser();

  if (!user) {
    redirect("/login");
  }

  if (!user.role) {
    redirect("/onboarding");
  }

  if (user.role !== role) {
    redirect(resolveRoleRedirect(user.role));
  }

  if (user.onboardingComplete === true) {
    redirect(resolveRoleRedirect(role));
  }

  return user;
}

export function getDemoUserForRole(role: UserRole) {
  const demoUser = demoSessionUsers[role];
  return demoUser ? { ...demoUser } : null;
}

export function resolveRoleRedirect(role: UserRole | null | undefined) {
  if (role === "admin") return "/dashboard/admin";
  if (role === "buyer") return "/dashboard/buyer";
  if (role === "artist") return "/dashboard/artist";
  return "/onboarding";
}

export function resolveOnboardingPath(role?: UserRole | null) {
  if (role === "artist") return "/onboarding/artist";
  if (role === "buyer") return "/onboarding/buyer";
  return "/onboarding";
}

export function resolvePostAuthRedirect(user: Pick<SessionUser, "role" | "onboardingComplete">) {
  if (!user.role) {
    return "/onboarding";
  }

  if ((user.role === "artist" || user.role === "buyer") && user.onboardingComplete !== true) {
    return resolveOnboardingPath(user.role);
  }

  return resolveRoleRedirect(user.role);
}

export function resolvePostLoginRedirect(
  user: Pick<SessionUser, "role" | "onboardingComplete">,
  redirectTo?: string | null
) {
  const defaultPath = user.role === "artist" && user.onboardingComplete === true
    ? "/artist/dashboard"
    : resolvePostAuthRedirect(user);

  if (!user.role) {
    return "/onboarding";
  }

  if ((user.role === "artist" || user.role === "buyer") && user.onboardingComplete !== true) {
    return defaultPath;
  }

  if (!redirectTo || !resolveSafeNextPath(redirectTo, "")) {
    return defaultPath;
  }

  if (redirectTo === "/account/security") return redirectTo;

  if (user.role === "admin") {
    return redirectTo.startsWith("/admin") || redirectTo.startsWith("/dashboard/admin") ? redirectTo : defaultPath;
  }

  if (user.role === "artist") {
    return redirectTo.startsWith("/artist") || redirectTo.startsWith("/dashboard/artist") ? redirectTo : defaultPath;
  }

  return redirectTo.startsWith("/buyer") || redirectTo.startsWith("/dashboard/buyer") ? redirectTo : defaultPath;
}

export function getAuthModeLabel() {
  if (env.demoMode) {
    return "Demo mode";
  }

  return hasSupabaseEnv ? "Supabase" : "Misconfigured";
}

function resolveUserRole(rawRole: unknown): UserRole | null {
  if (rawRole === "artist" || rawRole === "buyer" || rawRole === "admin") {
    return rawRole;
  }
  return null;
}

async function getPersistedUserState(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  userId: string,
  fallbackFullName: string,
  email: string,
  userRow: UserProfileCompatRow | null
) {
  const role = resolveUserRole(userRow?.role);
  const fullName = String(userRow?.full_name || fallbackFullName);
  const onboardingStep = role === "admin" ? null : String(userRow?.onboarding_step || "");
  const onboardingComplete = await resolveStoredOnboardingCompletion(supabase, userId, role, userRow);

  return {
    id: userId,
    email,
    role,
    fullName,
    avatarPath: userRow?.avatar_path || null,
    avatarUrl: resolvePublicStorageAssetUrl({
      bucket: storageBuckets.avatars,
      path: userRow?.avatar_path,
      fallbackUrl: userRow?.avatar_url || null
    }),
    onboardingStartedAt: userRow?.onboarding_started_at || null,
    onboardingCompletedAt: userRow?.onboarding_completed_at || null,
    onboardingStep,
    onboardingUpdatedAt: userRow?.updated_at || null,
    onboardingData: (userRow?.onboarding_payload as Record<string, unknown> | null) || {},
    onboardingComplete
  } satisfies SessionUser;
}

export async function resolveStoredOnboardingCompletion(
  supabase: AppSupabaseClient,
  userId: string,
  role: UserRole | null,
  profile: Pick<UserProfileCompatRow, "onboarding_completed_at" | "onboarding_step"> | null
) {
  const onboardingCompletedAt = profile?.onboarding_completed_at;
  const onboardingStep = profile?.onboarding_step;
  // Only unmarked legacy Buyer profiles require a table lookup.
  const buyer = role === "buyer" && !onboardingCompletedAt && !onboardingStep
    ? await supabase.from("buyer_profiles").select("id").eq("user_id", userId).maybeSingle()
    : null;
  return inferOnboardingCompletionState({
    role,
    onboardingCompletedAt,
    onboardingStep,
    hasBuyerProfile: Boolean(!buyer?.error && buyer?.data)
  });
}
