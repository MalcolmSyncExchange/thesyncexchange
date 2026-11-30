"use server";

import { redirect } from "next/navigation";

import { createPayoutSetupLink, payoutSettingsPath } from "@/services/artist/payout-setup";
import { requireSession } from "@/services/auth/session";

export async function startPayoutSetup() {
  const artist = await requireSession("artist");
  const link = await createPayoutSetupLink(artist.id);
  redirect(link ?? `${payoutSettingsPath}?setup=try-again`);
}
