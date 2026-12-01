import Link from "next/link";
import { z } from "zod";

import { ArtistPageHeading } from "@/components/artist/artist-page-heading";
import { buttonVariants } from "@/components/ui/button";
import { formatCurrency, formatEnumLabel } from "@/lib/utils";
import { requireSession } from "@/services/auth/session";
import { performLicensingRequest } from "@/services/licensing/records";

const pageSize = 20;
const maxPage = 10_000;
const artistLicenses = z.object({
  role: z.literal("artist"),
  total: z.number().int().nonnegative(),
  items: z.array(z.object({
    orderId: z.string().uuid(),
    title: z.string().nullable(),
    licenseName: z.string(),
    use: z.string().nullable(),
    territory: z.string().nullable(),
    amountCents: z.number().int().nonnegative(),
    currency: z.string().regex(/^[A-Za-z]{3}$/),
    createdAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
    agreementNumber: z.string().nullable(),
    lifecycle: z.object({
      contractualState: z.enum(["pending", "issued", "active", "expired", "terminated", "revoked"]),
      paymentState: z.string(),
      paymentHold: z.boolean(),
      issuanceState: z.enum(["pending", "issued", "failed"]),
      testOnly: z.boolean(),
    }),
  })).max(pageSize),
});
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const paginationClass = buttonVariants({ variant: "outline", className: "min-h-11" });

export default async function LicensesPage({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  await requireSession("artist");
  const { page: requestedPage } = await searchParams;
  const page = typeof requestedPage === "string" && /^\d{1,5}$/.test(requestedPage) ?
    Math.max(1, Math.min(maxPage, Number(requestedPage))) : 1;
  const response = await performLicensingRequest({ action: "list", page, size: pageSize }).catch(() => null);
  const result = artistLicenses.safeParse(response);
  const records = result.success ? result.data : null;
  const pageCount = Math.min(maxPage, Math.ceil((records?.total ?? 0) / pageSize));

  return (
    <div className="space-y-6">
      <ArtistPageHeading title="Licensing Activity"
        description="Track license records for your music, including contract and payment status."
        info="The order amount is the recorded license price. Your share of licensing earnings is reported separately in Finances." />
      {!records ? (
        <section role="status" className="space-y-3 rounded-xl border border-border bg-card p-5">
          <h2 className="font-semibold">Licensing activity temporarily unavailable</h2>
          <a className={paginationClass} href={`/artist/licenses?page=${page}`}>Try again</a>
        </section>
      ) : !records.items.length ? (
        <section className="space-y-3 rounded-xl border border-dashed border-border bg-card p-5">
          <h2 className="font-semibold">{page > 1 ? "No records on this page" : "No licensing activity yet"}</h2>
          {page > 1 ? <Link className={paginationClass} href="/artist/licenses">Back to first page</Link>
            : <p className="text-sm text-muted-foreground">License records will appear here when there are orders for your music.</p>}
        </section>
      ) : (
        <section aria-labelledby="license-records-heading" className="space-y-3">
          <h2 id="license-records-heading" className="text-lg font-semibold">License Records <span className="ml-1 text-sm font-normal text-muted-foreground">({records.total})</span></h2>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {records.items.map(record => (
              <li key={record.orderId} className="grid gap-3 p-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_minmax(0,1fr)]">
                <div className="min-w-0">
                  <h3 className="break-words font-semibold">{record.title || "Track title unavailable"}</h3>
                  <p className="mt-1 break-words text-sm text-muted-foreground">{record.licenseName}</p>
                  <p className="mt-1 break-words text-xs text-muted-foreground">{date.format(new Date(record.createdAt))}{record.agreementNumber ? ` · ${record.agreementNumber}` : ""}</p>
                </div>
                <div className="min-w-0 space-y-1 text-sm">
                  <p className="break-words">{record.use || "Use pending"} · {record.territory || "Territory pending"}</p>
                  <p className="font-semibold tabular-nums">{formatCurrency(record.amountCents / 100, record.currency)} <span className="font-normal text-muted-foreground">order amount</span></p>
                </div>
                <div className="min-w-0 space-y-1 break-words text-sm">
                  <p><span className="font-semibold">Contract</span> {formatEnumLabel(record.lifecycle.contractualState)}</p>
                  <p className="text-muted-foreground">Payment {formatEnumLabel(record.lifecycle.paymentState.toLowerCase())} · Agreement {formatEnumLabel(record.lifecycle.issuanceState)}</p>
                  {record.lifecycle.paymentHold ? <p className="font-medium">Payment hold</p> : null}
                  {record.lifecycle.testOnly ? <p className="font-medium">Test record · No commercial rights</p> : null}
                </div>
              </li>
            ))}
          </ul>
          {pageCount > 1 && (
            <nav aria-label="Licensing activity pages" className="flex flex-wrap items-center gap-3">
              {page > 1 ? <Link className={paginationClass} href={`/artist/licenses?page=${page - 1}`}>Previous</Link> : null}
              <span className="text-sm text-muted-foreground">Page {page} of {pageCount}</span>
              {page < pageCount ? <Link className={paginationClass} href={`/artist/licenses?page=${page + 1}`}>Next</Link> : null}
            </nav>
          )}
        </section>
      )}
    </div>
  );
}
