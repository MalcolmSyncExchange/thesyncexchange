import type { ReactNode } from "react";
import { ArtistInfo } from "./artist-info";

export function ArtistPageHeading({ title, description, info, action, className }: {
  title: string;
  description: string;
  info?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <header className={className ?? "flex flex-wrap items-end justify-between gap-4 border-b border-border pb-5"}>
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <h1 data-artist-page-title className="break-words text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          {info ? <ArtistInfo label={`About ${title}`}>{info}</ArtistInfo> : null}
        </div>
        <p className="mt-2 max-w-prose text-sm leading-6 text-muted-foreground">{description}</p>
      </div>
      {action}
    </header>
  );
}
