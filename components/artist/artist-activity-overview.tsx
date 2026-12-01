import type { ReactNode } from "react";

import styles from "@/components/artist/artist-activity.module.css";
import financeStyles from "@/components/finance/artist-finances.module.css";

const quantity = new Intl.NumberFormat("en-US");

export function ArtistActivityOverview({ title, metrics, children }: {
  title: string;
  metrics?: { label: string; value: number }[];
  children?: ReactNode;
}) {
  return (
    <section className={financeStyles.overview} aria-labelledby="artist-activity-overview">
      <h2 id="artist-activity-overview" className={financeStyles.overviewHeading}>{title}</h2>
      {metrics && (
        <dl className={styles.metrics}>
          {metrics.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{quantity.format(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {children && <div className={styles.state}>{children}</div>}
    </section>
  );
}
