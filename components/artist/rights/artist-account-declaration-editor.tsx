import { ArtistInfo } from "@/components/artist/artist-info";
import { ArtistDeclarationFields } from "@/components/artist/profile/artist-account-fields";
import financeStyles from "@/components/finance/artist-finances.module.css";
import { FormSubmitButton } from "@/components/forms/form-submit-button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ArtistDeclarations } from "@/lib/artist/account-contract";

type Props = {
  declarations: ArtistDeclarations;
  defaultLicensingPreferences?: string;
  version: string;
  feedback?: { kind: "error" | "success"; message: string };
  saveAction: (version: string, formData: FormData) => void | Promise<void>;
};

export function ArtistAccountDeclarationEditor({
  declarations,
  defaultLicensingPreferences,
  version,
  feedback,
  saveAction,
}: Props) {
  return (
    <section id="account-declarations" className={financeStyles.activity} aria-labelledby="account-declarations-heading">
      <header className={financeStyles.activityHeading}>
        <div className={financeStyles.sectionHeading}>
          <div className="flex items-center gap-1">
            <h2 id="account-declarations-heading">Account Declarations</h2>
            <ArtistInfo label="About account declarations" compact>
              Use Track Declarations to review ownership percentages, permissions and evidence for a specific track.
            </ArtistInfo>
          </div>
          <p>Update your private account-level rights information.</p>
        </div>
      </header>
      <form key={version} action={saveAction.bind(null, version)} className="space-y-4 border-t border-border px-4 py-4 sm:px-6">
        {feedback && (
          <p
            role={feedback.kind === "error" ? "alert" : "status"}
            className={`rounded-lg border px-3 py-2 text-sm [overflow-wrap:anywhere] ${feedback.kind === "error"
              ? "border-destructive/30 text-destructive"
              : "border-border bg-muted text-foreground"}`}
          >
            {feedback.message}
          </p>
        )}
        <ArtistDeclarationFields values={declarations} compact />
        {defaultLicensingPreferences !== undefined && (
          <div className="space-y-2">
            <Label htmlFor="accountLicensingPreferences">Licensing preferences (optional, private)</Label>
            <Textarea
              id="accountLicensingPreferences"
              name="defaultLicensingPreferences"
              defaultValue={defaultLicensingPreferences}
              maxLength={3000}
              rows={3}
            />
          </div>
        )}
        <div className="flex justify-end border-t border-border pt-3">
          <FormSubmitButton type="submit" className="min-h-11 w-full sm:w-auto" pendingLabel="Saving account declarations…">
            Save account declarations
          </FormSubmitButton>
        </div>
      </form>
    </section>
  );
}
