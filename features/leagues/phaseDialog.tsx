"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Container for a match phase: full screen on mobile, a centered column no
 * wider than the match view on larger screens, scrolling inside.
 */
export function PhaseDialog({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  return (
    <div className="fixed inset-0 z-40 flex bg-ink/50 sm:items-center sm:justify-center sm:p-4">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
        }}
        className="h-full w-full overflow-y-auto overscroll-contain bg-background sm:h-auto sm:max-h-[min(720px,90dvh)] sm:max-w-2xl"
      >
        {children}
      </div>
    </div>
  );
}
