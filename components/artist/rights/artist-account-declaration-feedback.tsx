"use client";

import { useEffect, useRef } from "react";

export function ArtistAccountDeclarationFeedback({ kind, message }: {
  kind: "error" | "success";
  message: string;
}) {
  const feedback = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    feedback.current?.focus();
  }, [kind, message]);

  return (
    <p
      ref={feedback}
      tabIndex={-1}
      role={kind === "error" ? "alert" : "status"}
      className={`scroll-mt-24 rounded-lg border px-3 py-2 text-sm [overflow-wrap:anywhere] ${kind === "error"
        ? "border-destructive/30 text-destructive"
        : "border-border bg-muted text-foreground"}`}
    >
      {message}
    </p>
  );
}
