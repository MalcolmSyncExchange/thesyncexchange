"use client";

import { useLayoutEffect, useId, useRef, useState } from "react";
import { Info } from "lucide-react";

export function ArtistInfo({ label, children, onDark = false, compact = false }: {
  label: string;
  children: string;
  onDark?: boolean;
  compact?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = !dismissed && (hovered || focused || pinned);

  useLayoutEffect(() => {
    if (!visible) return;

    function positionTooltip() {
      const anchor = button.current?.getBoundingClientRect();
      const tip = tooltip.current;
      if (!anchor || !tip) return;
      const { width, height } = tip.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const margin = 12;
      const centered = anchor.left + (anchor.width - width) / 2;
      const left = Math.max(margin, Math.min(centered, clientWidth - width - margin));
      const preferredTop = anchor.bottom + height <= clientHeight - margin ? anchor.bottom : anchor.top - height;
      const top = Math.max(margin, Math.min(preferredTop, clientHeight - height - margin));
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
      tip.style.visibility = anchor.bottom < 0 || anchor.top > clientHeight ? "hidden" : "visible";
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setPinned(false);
        setDismissed(true);
      }
    }

    positionTooltip();
    window.addEventListener("scroll", positionTooltip, true);
    window.addEventListener("resize", positionTooltip);
    window.addEventListener("keydown", dismissOnEscape);
    return () => {
      window.removeEventListener("scroll", positionTooltip, true);
      window.removeEventListener("resize", positionTooltip);
      window.removeEventListener("keydown", dismissOnEscape);
    };
  }, [visible]);

  return (
    <span
      className="inline-flex shrink-0 align-middle"
      onPointerEnter={event => {
        if (event.pointerType !== "touch") {
          setHovered(true);
          setDismissed(false);
        }
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <button ref={button} type="button" aria-label={label} aria-describedby={id} aria-expanded={visible}
        className={`inline-grid ${compact ? "size-6" : "size-11"} place-items-center rounded-full focus-visible:outline focus-visible:outline-2 ${onDark
          ? "text-teal-100 hover:bg-white/10 focus-visible:outline-white"
          : "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-ring"}`}
        onFocus={event => {
          setFocused(event.currentTarget.matches(":focus-visible"));
          setDismissed(false);
        }}
        onBlur={() => { setFocused(false); setPinned(false); }}
        onClick={() => { setDismissed(pinned); setPinned(!pinned); }}>
        <Info className={compact ? "size-4" : "size-[18px]"} aria-hidden="true" />
      </button>
      <span ref={tooltip} id={id} role="tooltip" hidden={!visible}
        className="fixed z-50 w-64 max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-24px)] overflow-y-auto rounded-lg border border-border bg-popover p-3 text-sm font-normal leading-5 text-popover-foreground shadow-lg">
        {children}
      </span>
    </span>
  );
}
