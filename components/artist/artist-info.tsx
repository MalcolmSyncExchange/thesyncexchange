"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Info } from "lucide-react";

export function ArtistInfo({ label, children, onDark = false }: { label: string; children: string; onDark?: boolean }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [left, setLeft] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = !dismissed && (hovered || focused || pinned);

  function alignTooltip() {
    const bounds = button.current?.getBoundingClientRect();
    if (!bounds) return;
    const viewport = document.documentElement.clientWidth;
    const width = Math.min(256, viewport - 32);
    const centered = bounds.left + bounds.width / 2 - width / 2;
    setLeft(Math.max(16, Math.min(centered, viewport - width - 16)) - bounds.left);
  }

  useEffect(() => {
    if (!visible) return;
    window.addEventListener("resize", alignTooltip);
    return () => window.removeEventListener("resize", alignTooltip);
  }, [visible]);

  return (
    <span
      className="relative inline-flex shrink-0"
      onPointerEnter={event => {
        if (event.pointerType !== "touch") {
          alignTooltip();
          setHovered(true);
          setDismissed(false);
        }
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <button ref={button} type="button" aria-label={label} aria-describedby={id} aria-expanded={visible}
        className={`inline-grid size-11 place-items-center rounded-full focus-visible:outline focus-visible:outline-2 ${onDark
          ? "text-teal-100 hover:bg-white/10 focus-visible:outline-white"
          : "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-ring"}`}
        onFocus={event => {
          alignTooltip();
          setFocused(event.currentTarget.matches(":focus-visible"));
          setDismissed(false);
        }}
        onBlur={() => { setFocused(false); setPinned(false); }}
        onClick={() => { alignTooltip(); setDismissed(pinned); setPinned(!pinned); }}
        onKeyDown={event => {
          if (event.key === "Escape" && visible) {
            event.stopPropagation();
            setPinned(false);
            setDismissed(true);
          }
        }}>
        <Info className="size-[18px]" aria-hidden="true" />
      </button>
      <span id={id} role="tooltip" hidden={!visible} style={{ left }}
        className="absolute top-full z-30 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-3 text-sm font-normal leading-5 text-popover-foreground shadow-lg">
        {children}
      </span>
    </span>
  );
}
