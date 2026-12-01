import { FileText } from "lucide-react";
import Link from "next/link";
import { z } from "zod";

import { ArtistActivityOverview } from "@/components/artist/artist-activity-overview";
import styles from "@/components/artist/artist-activity.module.css";
import { ArtistInfo } from "@/components/artist/artist-info";
import { ArtistPageHeading } from "@/components/artist/artist-page-heading";
import financeStyles from "@/components/finance/artist-finances.module.css";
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
}).refine(({ items, total }) => items.length <= total);
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

export default async function LicensesPage({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  await requireSession("artist");
  const { page: requestedPage } = await searchParams;
  const page = typeof requestedPage === "string" && /^\d{1,5}$/.test(requestedPage) ?
    Math.max(1, Math.min(maxPage, Number(requestedPage))) : 1;
  const response = await performLicensingRequest({ action: "list", page, size: pageSize }).catch(() => null);
  const result = artistLicenses.safeParse(response);
  const records = result.success ? result.data : null;
  const firstPaymentHold = records?.items.findIndex(record => record.lifecycle.paymentHold);
  const pageCount = Math.min(maxPage, Math.ceil((records?.total ?? 0) / pageSize));

  const metrics = records ? [
    { label: "License records", value: records.total },
    ...(records.total ? [{ label: "On this page", value: records.items.length, help: "This counts the records shown on the current page. License records is the total across all pages for your music." }] : []),
  ] : undefined;

  return (
    <div className={financeStyles.page}>
      <ArtistPageHeading className={financeStyles.pageHeader} title="Licensing Activity"
        description="Track orders for your music and see where each contract, payment, and agreement stands."
        info="This lists license records tied to your music, including test records. Test records do not grant commercial rights." />

      <ArtistActivityOverview title="Licensing Overview" metrics={metrics}>
        {!records ? (
          <>
            <h3>Licensing activity temporarily unavailable</h3>
            <p role="status">We couldn’t load your license records.</p>
            <a className={styles.heroAction} href={`/artist/licenses?page=${page}`}>Try again</a>
          </>
        ) : records.total === 0 ? (
          <>
            <h3>No licensing activity yet</h3>
            <p>License records will appear here when there are orders for your music.</p>
          </>
        ) : !records.items.length ? (
          <>
            <h3>No records on this page</h3>
            <Link className={styles.heroAction} href="/artist/licenses">Back to first page</Link>
          </>
        ) : null}
      </ArtistActivityOverview>

      {records && records.items.length > 0 && (
        <section className={financeStyles.activity} aria-labelledby="license-records-heading">
          <header className={financeStyles.activityHeading}>
            <div className={financeStyles.sectionHeading}>
              <h2 id="license-records-heading">License Records</h2>
            </div>
          </header>
          <ul className={styles.recordList} role="list">
            {records.items.map((record, index) => (
              <li className={styles.record} key={record.orderId}>
                <div className={styles.identity}>
                  <span className={financeStyles.trackIcon}><FileText aria-hidden="true" /></span>
                  <div className="min-w-0">
                    <h3>{record.title || "Track title unavailable"}</h3>
                    <p className={styles.secondary}>{record.licenseName}</p>
                    <p className={`${styles.secondary} ${styles.recordMeta}`}>
                      <time dateTime={record.createdAt}>{date.format(new Date(record.createdAt))}</time>
                      {record.agreementNumber ? ` · ${record.agreementNumber}` : ""}
                    </p>
                  </div>
                </div>
                <dl className={styles.fields}>
                  <div><dt>Usage</dt><dd>{record.use || "Pending"}</dd></div>
                  <div><dt>Territory</dt><dd>{record.territory || "Pending"}</dd></div>
                </dl>
                <dl className={styles.fields}>
                  <div><dt>Order amount{index === 0 && <> <ArtistInfo label="About order amount" compact>The price recorded for the whole order. Your own share is reported separately under Finances. The order amount does not show what was paid to you.</ArtistInfo></>}</dt><dd className={styles.amount}>{formatCurrency(record.amountCents / 100, record.currency)}</dd></div>
                </dl>
                <div>
                  <dl className={styles.fields}>
                    <div><dt>Contract{index === 0 && <> <ArtistInfo label="About contract" compact>The state of the license itself, such as active, expired, or revoked. Payment and agreement status are tracked separately.</ArtistInfo></>}</dt><dd className={styles.contract}>{formatEnumLabel(record.lifecycle.contractualState)}</dd></div>
                    <div className="grid grid-cols-2 gap-2">
                      <div><dt>Payment</dt><dd>{formatEnumLabel(record.lifecycle.paymentState.toLowerCase()) || "Unavailable"}</dd></div>
                      <div><dt>Agreement{index === 0 && <> <ArtistInfo label="About agreement" compact>Whether the license agreement has been issued, is pending, or failed to issue. This is separate from payment and contract status.</ArtistInfo></>}</dt><dd>{formatEnumLabel(record.lifecycle.issuanceState)}</dd></div>
                    </div>
                  </dl>
                  {record.lifecycle.paymentHold && (
                    <p className={styles.footnote}>Payment hold{index === firstPaymentHold && <> <ArtistInfo label="About payment hold" compact>This order has a payment or checkout restriction. The state of the license is tracked separately.</ArtistInfo></>}</p>
                  )}
                  {record.lifecycle.testOnly ? <p className={styles.footnote}>Test record · No commercial rights</p> : null}
                </div>
              </li>
            ))}
          </ul>
          {pageCount > 1 && (
            <nav aria-label="Licensing activity pages" className={styles.pagination}>
              {page > 1 ? <Link className={financeStyles.outlineButton} href={`/artist/licenses?page=${page - 1}`}>Previous</Link> : null}
              <span className={styles.secondary}>Page {page} of {pageCount}</span>
              {page < pageCount ? <Link className={financeStyles.outlineButton} href={`/artist/licenses?page=${page + 1}`}>Next</Link> : null}
            </nav>
          )}
        </section>
      )}
    </div>
  );
}
