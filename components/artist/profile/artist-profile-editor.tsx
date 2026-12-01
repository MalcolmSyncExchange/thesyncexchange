import Image from "next/image";
import Link from "next/link";
import {
  ArrowUpRight,
  CheckCircle2,
  CircleAlert,
  CircleHelp,
  Eye,
  FileCheck2,
  Globe2,
  Link2,
  LockKeyhole,
  Music2,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { ArtistInfo } from "@/components/artist/artist-info";
import { FormSubmitButton } from "@/components/forms/form-submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { saveArtistProfileAction } from "@/services/auth/actions";
import type { ArtistOnboardingValues } from "@/services/auth/onboarding";
import { ArtistIdentityFields, ArtistDeclarationFields, ArtistNoticeField } from "./artist-account-fields";
import styles from "./artist-profile-editor.module.css";

const sections = [
  { id: "public-profile", title: "Public profile", icon: Globe2 },
  { id: "public-links", title: "Public links", icon: Link2 },
  { id: "private-account", title: "Private account", icon: LockKeyhole },
  { id: "rights-declarations", title: "Rights declarations", icon: Music2 },
  { id: "account-acknowledgment", title: "Account acknowledgment", icon: FileCheck2 },
] as const;

const publicLinks = [
  { key: "website", label: "Website", placeholder: "https://yourwebsite.com" },
  { key: "instagram", label: "Instagram", placeholder: "@artistname" },
  { key: "spotify", label: "Spotify", placeholder: "https://open.spotify.com/artist/…" },
  { key: "youtube", label: "YouTube", placeholder: "https://www.youtube.com/@artistname" },
] as const;

function ProfileSection({
  id,
  title,
  icon: Icon,
  description,
  help,
  children,
}: {
  id: string;
  title: string;
  icon: LucideIcon;
  description?: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={styles.section} aria-labelledby={`${id}-heading`}>
      <header className={styles.sectionHeader}>
        <span className={styles.sectionIcon}><Icon aria-hidden="true" /></span>
        <div>
          <div className="flex items-center gap-1"><h2 id={`${id}-heading`}>{title}</h2>{help && <ArtistInfo label={`About ${title.toLowerCase()}`} compact>{help}</ArtistInfo>}</div>
          {description && <p>{description}</p>}
        </div>
      </header>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

function ProfilePhoto({ values }: { values: ArtistOnboardingValues }) {
  const initials = values.artistName.trim().split(/\s+/).slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "").join("").toLocaleUpperCase();

  return (
    <div className={styles.photo}>
      <div className={styles.avatar} aria-hidden="true">
        {values.avatarUrl ? (
          <Image unoptimized src={values.avatarUrl} alt="" width={88} height={88} />
        ) : initials ? <span>{initials}</span> : <UserRound />}
      </div>
      <div className={styles.photoFields}>
        <Label htmlFor="avatarFile">Profile image <span>(optional)</span></Label>
        <Input
          id="avatarFile"
          name="avatarFile"
          type="file"
          accept=".jpg,.jpeg,.png,.webp"
          aria-describedby="avatar-format"
          className={styles.fileInput}
        />
        <p id="avatar-format">JPEG, PNG or WebP. Up to 10 MiB and 16 megapixels.</p>
        {values.avatarPath && (
          <label className={styles.removePhoto}>
            <input type="checkbox" name="removeAvatar" />
            Remove current image
            <span className="sr-only">. Leave the file upload blank to remove it.</span>
          </label>
        )}
      </div>
    </div>
  );
}

export function ArtistProfileEditor({
  values,
  error,
  saved,
}: {
  values: ArtistOnboardingValues;
  error?: string;
  saved?: boolean;
}) {
  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <div className="flex items-center gap-1"><h1 data-artist-page-title="prominent">Artist Profile</h1>
            <ArtistInfo label="About profile visibility">The public sections are shown in Buyer Preview. Account details, declarations and licensing preferences are private.</ArtistInfo></div>
          <p>Manage how buyers see you and update your private account details.</p>
        </div>
        <div className={styles.headerActions}>
          <div className={styles.previewAction}>
            <a className="underline" href="/artist/profile/preview">
              <Eye aria-hidden="true" /> Open Buyer Preview <ArrowUpRight aria-hidden="true" />
            </a>
          </div>
          <Link href="/account/support" className={styles.helpLink}>
            <CircleHelp aria-hidden="true" /> Get help
          </Link>
        </div>
      </header>

      {error ? (
        <div role="alert" className={`${styles.feedback} ${styles.error}`}>
          <CircleAlert aria-hidden="true" />
          <div><strong>Profile couldn’t be saved</strong><p>{error}</p></div>
        </div>
      ) : saved ? (
        <div role="status" className={styles.feedback}>
          <CheckCircle2 aria-hidden="true" />
          <div><strong>Profile saved</strong><p>Buyer preview shows your latest public details.</p></div>
        </div>
      ) : null}

      <form action={saveArtistProfileAction} className={styles.form}>
        <input type="hidden" name="onboardingVersion" value={values.onboardingVersion} />
        <div className={styles.layout}>
          <aside className={styles.rail}>
            <nav aria-label="Profile sections">
              <p className={styles.railTitle}>On this page</p>
              <ul>
                {sections.map(({ id, title }) => (
                  <li key={id}><a href={`#${id}`}>{title}</a></li>
                ))}
              </ul>
            </nav>
            <nav aria-label="Related account settings" className={styles.related}>
              <p className={styles.railTitle}>Related settings</p>
              <ul>
                <li><Link href="/artist/account-security">Account Security <ArrowUpRight aria-hidden="true" /></Link></li>
                <li><Link href="/artist/payout-settings">Payout Settings <ArrowUpRight aria-hidden="true" /></Link></li>
              </ul>
            </nav>
          </aside>

          <div className={styles.sections}>
            <ProfileSection {...sections[0]} description="Your image, artist name, location and bio are visible to buyers.">
              <ProfilePhoto values={values} />
              <div className={styles.fieldGrid}>
                <div className={styles.field}>
                  <Label htmlFor="artistName">Artist or stage name</Label>
                  <Input id="artistName" name="artistName" minLength={2} maxLength={120} defaultValue={values.artistName} required />
                </div>
                <div className={styles.field}>
                  <Label htmlFor="location">Public location</Label>
                  <Input id="location" name="location" placeholder="City, region" minLength={2} maxLength={120} defaultValue={values.location} required />
                </div>
              </div>
              <div className={styles.field}>
                <Label htmlFor="bio">Bio</Label>
                <Textarea
                  id="bio"
                  name="bio"
                  aria-describedby="bio-help"
                  minLength={24}
                  maxLength={5000}
                  defaultValue={values.bio}
                  required
                  rows={5}
                />
                <p id="bio-help">Tell buyers what you make, what sets your sound apart and where it fits.</p>
              </div>
            </ProfileSection>

            <ProfileSection {...sections[1]} description="Add links so buyers can explore more of your work.">
              <div className={styles.fieldGrid}>
                {publicLinks.map(({ key, label, placeholder }) => (
                  <div key={key} className={styles.field}>
                    <Label htmlFor={key}>{label} <span>(optional)</span></Label>
                    <Input
                      id={key}
                      name={key}
                      type={key === "instagram" ? "text" : "url"}
                      maxLength={key === "instagram" ? 120 : 2048}
                      autoCapitalize="none"
                      spellCheck={false}
                      defaultValue={values[key]}
                      placeholder={placeholder}
                    />
                  </div>
                ))}
              </div>
            </ProfileSection>

            <ProfileSection {...sections[2]}>
              <div className={styles.field}>
                <Label htmlFor="fullName">Account display name</Label>
                <Input id="fullName" name="fullName" aria-describedby="display-name-help" minLength={2} maxLength={120} defaultValue={values.fullName} required />
                <p id="display-name-help">This name is used in your workspace.</p>
              </div>
              <div className={styles.sharedFields}><ArtistIdentityFields values={values} /></div>
            </ProfileSection>

            <ProfileSection {...sections[3]} help="These private declarations describe which recording and composition rights you control or represent. Each track still needs its own ownership and permissions review.">
              <div className={styles.sharedFields}><ArtistDeclarationFields values={values} /></div>
              <div className={styles.field}>
                <Label htmlFor="defaultLicensingPreferences">Licensing preferences <span>(optional, private)</span></Label>
                <Textarea id="defaultLicensingPreferences" name="defaultLicensingPreferences" maxLength={3000} defaultValue={values.defaultLicensingPreferences} rows={3} />
              </div>
            </ProfileSection>

            <ProfileSection {...sections[4]}>
              <div className={styles.sharedFields}><ArtistNoticeField accepted={values.noticeAccepted} /></div>
            </ProfileSection>
          </div>
        </div>

        <footer className={styles.saveBar}>
          <p>Changes across all sections are saved together.</p>
          <FormSubmitButton type="submit" size="lg" pendingLabel="Saving profile…">Save profile changes</FormSubmitButton>
        </footer>
      </form>
    </div>
  );
}
